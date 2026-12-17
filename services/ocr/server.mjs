import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";

const maxBytes = 5_000_000;
let busy = false;

function imageDimensions(bytes) {
  if (
    bytes.length >= 29 &&
    bytes.readBigUInt64BE(0) === 0x89504e470d0a1a0an &&
    bytes.toString("ascii", 12, 16) === "IHDR"
  ) {
    return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  }
  if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8) return null;
  for (let i = 2; i + 9 < bytes.length && bytes[i] === 255;) {
    const marker = bytes[i + 1];
    if (marker === 255) {
      i++;
      continue;
    }
    const length = bytes.readUInt16BE(i + 2);
    if (length < 2 || i + 2 + length > bytes.length || marker === 0xda) break;
    if ([0xc0, 0xc1, 0xc2].includes(marker) && length >= 8)
      return [bytes.readUInt16BE(i + 7), bytes.readUInt16BE(i + 5)];
    i += 2 + length;
  }
  return null;
}

function recognize(bytes) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "tesseract",
      ["stdin", "stdout", "-l", "eng", "--psm", "3", "tsv"],
      { timeout: 12_000, maxBuffer: 512_000, killSignal: "SIGKILL" },
      (error, output) => (error ? reject(error) : resolve(output)),
    );
    child.stdin.on("error", () => {});
    child.stdin.end(bytes);
  });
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
      if (level !== "5" || !text) return [];
      return [
        {
          text,
          line: [block, paragraph, line].join("."),
          box: [left, top, width, height].map(Number),
          confidence: Number(confidence),
        },
      ];
    });
}

createServer(
  { requestTimeout: 8_000, headersTimeout: 4_000 },
  async (req, res) => {
    const respond = (status, data) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(data));
    };
    if (req.url !== "/recognize" || req.method !== "POST")
      return respond(404, { message: "Unknown route" });
    if (busy)
      return respond(429, {
        message: "Document processing is busy. Try again shortly.",
      });
    const size = Number(req.headers["content-length"]);
    if (!Number.isSafeInteger(size) || size < 1 || size > maxBytes)
      return respond(413, { message: "Choose an image under 5 MB." });
    busy = true;
    try {
      const bytes = Buffer.alloc(size);
      let offset = 0;
      for await (const chunk of req) {
        if (offset + chunk.length > size) throw Error("Invalid payload length");
        chunk.copy(bytes, offset);
        offset += chunk.length;
      }
      if (offset !== size) throw Error("Invalid payload length");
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
      const detected = words(await recognize(bytes));
      if (!detected.length)
        return respond(422, {
          message:
            "No text detected. Try a sharper image with better lighting.",
        });
      respond(200, {
        digest: createHash("sha256").update(bytes).digest("hex"),
        dimensions,
        words: detected,
      });
    } catch {
      respond(422, {
        message:
          "Could not read this image within the processing limit. Try a clear, cropped PNG or JPEG.",
      });
    } finally {
      busy = false;
    }
  },
).listen(7070, "0.0.0.0");
