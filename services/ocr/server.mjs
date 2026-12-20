import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";

const maxBytes = 5_000_000;
const maxPdfPages = 4;
const maxConcurrent = 2;
let activeRequests = 0;
const activeChildren = new Set();

function imageDimensions(bytes) {
  if (
    bytes.length >= 29 &&
    bytes.readBigUInt64BE(0) === 0x89504e470d0a1a0an &&
    bytes.toString("ascii", 12, 16) === "IHDR"
  ) {
    return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  }
  if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8) return null;
  for (let i = 2; i + 1 < bytes.length && bytes[i] === 255;) {
    const marker = bytes[i + 1];
    if (marker === 255) {
      i++;
      continue;
    }
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      i += 2;
      continue;
    }
    if (i + 3 >= bytes.length) break;
    const length = bytes.readUInt16BE(i + 2);
    if (length < 2 || i + 2 + length > bytes.length || marker === 0xda) break;
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker) && length >= 8)
      return [bytes.readUInt16BE(i + 7), bytes.readUInt16BE(i + 5)];
    i += 2 + length;
  }
  return null;
}

function run(command, args, bytes, timeout, maxBuffer, encoding, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("Request aborted"));
    let onAbort;
    const child = execFile(
      command,
      args,
      { timeout, maxBuffer, encoding, killSignal: "SIGKILL" },
      (error, output) => {
        activeChildren.delete(child);
        if (onAbort && signal) signal.removeEventListener("abort", onAbort);
        return error ? reject(error) : resolve(output);
      },
    );
    activeChildren.add(child);
    if (signal) {
      onAbort = () => {
        try { child.kill("SIGKILL"); } catch { /* ignore */ }
      };
      signal.addEventListener("abort", onAbort, { once: true });
    }
    child.stdin.on("error", () => {});
    child.stdin.end(bytes);
  });
}

function preprocessImage(bytes, mediaType, upscale = false, timeout = 6_000, signal) {
  const inputFmt = mediaType === "image/png" ? "png:-" : "jpeg:-";
  const resizeArgs = upscale ? ["-resize", "200%"] : [];
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("Request aborted"));
    let onAbort;
    const child = execFile(
      "convert",
      [
        "-limit", "memory", "64MiB",
        "-limit", "map", "64MiB",
        "-limit", "disk", "16MiB",
        "-limit", "area", "16MP",
        "-limit", "thread", "1",
        "-limit", "time", "5",
        inputFmt,
        "-colorspace", "Gray",
        ...resizeArgs,
        "-deskew", "40%",
        "-negate",
        "-lat", "55x55+6%",
        "-negate",
        "png:-",
      ],
      { timeout, maxBuffer: 8_000_000, encoding: "buffer", killSignal: "SIGKILL" },
      (error, output) => {
        activeChildren.delete(child);
        if (onAbort && signal) signal.removeEventListener("abort", onAbort);
        return error ? reject(error) : resolve(output);
      },
    );
    activeChildren.add(child);
    if (signal) {
      onAbort = () => {
        try { child.kill("SIGKILL"); } catch { /* ignore */ }
      };
      signal.addEventListener("abort", onAbort, { once: true });
    }
    child.stdin.on("error", () => {});
    child.stdin.end(bytes);
  });
}

function medianConfidence(wordList) {
  if (!wordList.length) return 0;
  const sorted = wordList.map((w) => w.confidence).sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function detectLineSkew(wordList) {
  const byLine = new Map();
  for (const w of wordList) {
    const arr = byLine.get(w.line) ?? [];
    arr.push(w);
    byLine.set(w.line, arr);
  }
  let skewedLines = 0;
  for (const lineWords of byLine.values()) {
    if (lineWords.length < 2) continue;
    const first = lineWords[0];
    const last = lineWords[lineWords.length - 1];
    const dx = last.box[0] - first.box[0];
    if (dx < 40) continue;
    const y1 = first.box[1] + first.box[3] / 2;
    const y2 = last.box[1] + last.box[3] / 2;
    if (Math.abs(y2 - y1) / dx > 0.025) skewedLines++;
  }
  return skewedLines > 0;
}

function recognize(bytes, lang = "eng", timeout = 12_000, signal) {
  const safeLang = lang === "eng+hin" ? "eng+hin" : "eng";
  return run(
    "tesseract",
    ["stdin", "stdout", "-l", safeLang, "--psm", "3", "tsv"],
    bytes,
    timeout,
    512_000,
    "utf8",
    signal,
  );
}

async function scanPdf(bytes, lang = "eng", signal) {
  if (bytes.toString("ascii", 0, 5) !== "%PDF-")
    throw new Error("Invalid PDF header");
  const deadline = performance.now() + 32_000;
  const timeLeft = (limit) => {
    const remaining = Math.floor(deadline - performance.now());
    if (remaining < 1) throw new Error("PDF deadline exceeded");
    return Math.min(remaining, limit);
  };
  const info = await run(
    "pdfinfo",
    ["-"],
    bytes,
    timeLeft(5_000),
    32_000,
    "utf8",
    signal,
  );
  const count = Number(/^Pages:\s+(\d+)\s*$/m.exec(info)?.[1]);
  if (!Number.isInteger(count) || count < 1)
    throw new Error("Invalid page count");
  if (count > maxPdfPages)
    return { message: `Choose a PDF with up to ${maxPdfPages} pages.` };
  const pages = [];
  for (let page = 1; page <= count; page++) {
    if (signal?.aborted) throw new Error("Request aborted");
    const preview = await run(
      "pdftoppm",
      [
        "-f",
        String(page),
        "-l",
        String(page),
        "-singlefile",
        "-scale-to",
        "1600",
        "-gray",
        "-jpeg",
        "-jpegopt",
        "quality=82",
        "-",
      ],
      bytes,
      timeLeft(6_000),
      10_000_000,
      "buffer",
      signal,
    );
    const dimensions = imageDimensions(preview);
    if (!dimensions) throw new Error("Could not rasterize page");
    let detected = [];
    let warning;
    try {
      detected = words(await recognize(preview, lang, timeLeft(8_000), signal));
      if (!detected.length) warning = "No text detected on this page.";
    } catch (err) {
      if (signal?.aborted) throw err;
      if (err instanceof Error && err.message === "PDF deadline exceeded") {
        throw err;
      }
      warning = "Text recognition could not finish on this page.";
    }
    pages.push({
      page,
      dimensions,
      preview: preview.toString("base64"),
      words: detected,
      warning,
    });
  }
  return { pages };
}

function words(tsv) {
  return tsv
    .split("\n")
    .slice(1)
    .flatMap((row) => {
      const [
        level,
        ,
        block,
        paragraph,
        line,
        ,
        left,
        top,
        width,
        height,
        confidence,
        ...parts
      ] = row.split("\t");
      const text = parts.join(" ").trim();
      const box = [left, top, width, height].map(Number);
      const conf = Number(confidence);
      if (level !== "5" || !text || box.some((n) => !Number.isFinite(n)) || !Number.isFinite(conf)) return [];
      return [
        {
          text,
          line: [block, paragraph, line].join("."),
          box,
          confidence: conf,
        },
      ];
    });
}

const server = createServer(
  { requestTimeout: 8_000, headersTimeout: 4_000 },
  async (req, res) => {
    const respond = (status, data) => {
      res.writeHead(status, {
        "content-type": "application/json",
        "cache-control": "no-store",
      });
      res.end(JSON.stringify(data));
    };
    if (req.url === "/health" && req.method === "GET")
      return respond(200, { status: "ok", activeRequests });
    if (req.url !== "/recognize" || req.method !== "POST")
      return respond(404, { message: "Unknown route" });
    const contentType = String(req.headers["content-type"] ?? "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    if (!["application/pdf", "image/png", "image/jpeg"].includes(contentType))
      return respond(415, { message: "Unsupported document type; upload PNG, JPEG, or PDF." });
    if (activeRequests >= maxConcurrent)
      return respond(429, {
        message: "Document processing is busy. Try again shortly.",
      });
    const contentLenHeader = req.headers["content-length"];
    if (contentLenHeader === undefined)
      return respond(411, { message: "Content-Length header is required." });
    const size = Number(contentLenHeader);
    if (!Number.isSafeInteger(size) || size < 1 || size > maxBytes)
      return respond(413, { message: "Choose a document up to 5 MB." });
    const pdf = contentType === "application/pdf";
    const lang = req.headers["x-ocr-lang"] === "eng+hin" ? "eng+hin" : "eng";
    const abortController = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) abortController.abort();
    };
    res.once("close", onClose);
    activeRequests += 1;
    try {
      const bytes = Buffer.alloc(size);
      let offset = 0;
      for await (const chunk of req) {
        if (offset + chunk.length > size) throw Error("Invalid payload length");
        chunk.copy(bytes, offset);
        offset += chunk.length;
      }
      if (offset !== size) throw Error("Invalid payload length");
      const digest = createHash("sha256").update(bytes).digest("hex");
      if (pdf) {
        const result = await scanPdf(bytes, lang, abortController.signal);
        if (abortController.signal.aborted) return;
        if (result.message) return respond(422, result);
        return respond(200, { digest, ...result });
      }
      const detectedMediaType =
        bytes.length >= 8 && bytes.readBigUInt64BE(0) === 0x89504e470d0a1a0an
          ? "image/png"
          : "image/jpeg";
      const dimensions = imageDimensions(bytes);
      if (
        !dimensions ||
        dimensions.some((d) => d < 20 || d > 5000) ||
        dimensions[0] * dimensions[1] > 12_000_000
      )
        return respond(422, {
          message:
            "Choose a PNG or JPEG up to 5,000 pixels per side and 12 megapixels.",
        });
      if (detectedMediaType !== contentType)
        return respond(415, { message: "Document bytes do not match the uploaded media type." });
      const rawDetected = words(await recognize(bytes, lang, 12_000, abortController.signal));
      if (abortController.signal.aborted) return;
      let detected = rawDetected;
      let preprocessed = false;
      let enhancedPreview;
      let recognizedDimensions = dimensions;
      const skewed = detectLineSkew(rawDetected);
      if (
        !rawDetected.length ||
        medianConfidence(rawDetected) < 82 ||
        rawDetected.length < 6 ||
        skewed
      ) {
        try {
          const upscale = dimensions[0] <= 1800 && dimensions[1] <= 1800;
          const enhanced = await preprocessImage(bytes, detectedMediaType, upscale, 6_000, abortController.signal);
          if (abortController.signal.aborted) return;
          const enhancedDimensions = imageDimensions(enhanced);
          if (!enhancedDimensions) throw Error("Invalid enhanced image");
          const enhancedWords = words(await recognize(enhanced, lang, 12_000, abortController.signal));
          if (abortController.signal.aborted) return;
          if (
            (skewed && enhancedWords.length >= Math.max(4, rawDetected.length - 2) &&
              medianConfidence(enhancedWords) >= medianConfidence(rawDetected) - 1) ||
            enhancedWords.length > rawDetected.length ||
            medianConfidence(enhancedWords) > medianConfidence(rawDetected)
          ) {
            detected = enhancedWords;
            preprocessed = true;
            recognizedDimensions = enhancedDimensions;
            enhancedPreview = enhanced.toString("base64");
          }
        } catch {
          if (abortController.signal.aborted) return;
          // Keep raw OCR output if preprocessing exceeds resource limits.
        }
      }
      if (!detected.length)
        return respond(422, {
          message:
            "No text detected. Try a sharper image with better lighting.",
        });
      respond(200, {
        digest,
        dimensions: recognizedDimensions,
        preview: enhancedPreview,
        preprocessed,
        words: detected,
      });
    } catch (err) {
      if (abortController.signal.aborted || res.writableEnded) return;
      if (err instanceof Error && err.message === "PDF deadline exceeded") {
        return respond(504, {
          message: "PDF processing timed out. Upload a smaller or fewer-page PDF.",
        });
      }
      respond(422, {
        message: pdf
          ? "Could not read this PDF within the processing limit. Choose a readable, unencrypted PDF."
          : "Could not read this image within the processing limit. Try a clear, cropped PNG or JPEG.",
      });
    } finally {
      res.removeListener("close", onClose);
      activeRequests = Math.max(0, activeRequests - 1);
    }
  },
).listen(7070, "0.0.0.0");

function shutdownOcr() {
  for (const child of activeChildren) {
    try { child.kill("SIGKILL"); } catch { /* ignore */ }
  }
  activeChildren.clear();
  server.closeIdleConnections?.();
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 10_000).unref();
}
process.on("SIGINT", shutdownOcr);
process.on("SIGTERM", shutdownOcr);
