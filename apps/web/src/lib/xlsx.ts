const MAX_DECOMPRESSED_BYTES = 10_000_000;

export function decodeTextWithFallback(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes);
  if (view.length >= 2 && view[0] === 0xff && view[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(view.subarray(2));
  }
  if (view.length >= 2 && view[0] === 0xfe && view[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(view.subarray(2));
  }
  if (view.length >= 3 && view[0] === 0xef && view[1] === 0xbb && view[2] === 0xbf) {
    return new TextDecoder("utf-8", { fatal: true }).decode(view.subarray(3));
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(view);
  } catch {
    return new TextDecoder("windows-1252").decode(view);
  }
}

function unescapeXml(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : _m;
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : _m;
    })
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function colIndex(ref: string): number {
  const letters = /^[A-Z]+/i.exec(ref)?.[0]?.toUpperCase() ?? "";
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  if (!Number.isSafeInteger(idx) || idx < 1 || idx > 256) throw new Error("Worksheet columns exceed 256.");
  return idx - 1;
}

function csvCell(value: string): string {
  if (!/[",\r\n]/.test(value)) return value;
  return `"${value.replace(/"/g, '""')}"`;
}

async function inflateRawBounded(compressed: Uint8Array, expectedSize: number): Promise<Uint8Array> {
  if (expectedSize > MAX_DECOMPRESSED_BYTES) {
    throw new Error("Spreadsheet content exceeds the 10 MB decompressed safety limit.");
  }
  const stream = new Blob([Uint8Array.from(compressed)])
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > expectedSize) {
      await reader.cancel();
      throw new Error("Spreadsheet content exceeds the 10 MB decompressed safety limit.");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function readZipEntries(bytes: ArrayBuffer): Promise<Map<string, Uint8Array>> {
  const view = new DataView(bytes);
  const raw = new Uint8Array(bytes);
  if (raw.length < 22 || view.getUint32(0, true) !== 0x04034b50) {
    throw new Error("Invalid .xlsx file (missing ZIP signature).");
  }
  // Locate End of Central Directory (EOCD) from the end of the buffer.
  let eocdOffset = -1;
  for (let i = raw.length - 22; i >= Math.max(0, raw.length - 65_557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error("Invalid .xlsx archive directory.");
  const entryCount = view.getUint16(eocdOffset + 10, true);
  let cdOffset = view.getUint32(eocdOffset + 16, true);
  if (entryCount > 256 || cdOffset > eocdOffset) throw new Error("Spreadsheet archive is too complex.");
  let aggregate = 0;
  const files = new Map<string, Uint8Array>();

  for (let n = 0; n < entryCount; n++) {
    if (cdOffset + 46 > eocdOffset || view.getUint32(cdOffset, true) !== 0x02014b50)
      throw new Error("Invalid spreadsheet archive directory.");
    const method = view.getUint16(cdOffset + 10, true);
    const compSize = view.getUint32(cdOffset + 20, true);
    const uncompSize = view.getUint32(cdOffset + 24, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localOffset = view.getUint32(cdOffset + 42, true);
    if (cdOffset + 46 + nameLen + extraLen + commentLen > eocdOffset) throw new Error("Truncated spreadsheet archive directory.");
    const name = new TextDecoder("utf-8").decode(raw.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
    cdOffset += 46 + nameLen + extraLen + commentLen;

    if (
      name !== "xl/sharedStrings.xml" &&
      name !== "xl/styles.xml" &&
      name !== "xl/workbook.xml" &&
      name !== "xl/_rels/workbook.xml.rels" &&
      !/^xl\/worksheets\/sheet\d+\.xml$/i.test(name)
    ) {
      continue;
    }
    if (files.has(name) || uncompSize > MAX_DECOMPRESSED_BYTES - aggregate)
      throw new Error("Spreadsheet contains duplicate entries or exceeds the workbook safety limit.");
    if (localOffset + 30 > raw.length || view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new Error("Corrupted .xlsx entry header.");
    }
    const lNameLen = view.getUint16(localOffset + 26, true);
    const lExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    if (dataStart + compSize > raw.length) {
      throw new Error("Truncated .xlsx entry payload.");
    }
    const payload = raw.subarray(dataStart, dataStart + compSize);
    if (method === 0) {
      if (payload.byteLength > MAX_DECOMPRESSED_BYTES) throw new Error("Spreadsheet entry too large.");
      if (payload.byteLength !== uncompSize) throw new Error("Invalid spreadsheet entry size.");
      files.set(name, payload);
    } else if (method === 8) {
      const data = await inflateRawBounded(payload, uncompSize);
      if (data.byteLength !== uncompSize) throw new Error("Invalid spreadsheet entry size.");
      files.set(name, data);
    } else {
      throw new Error(`Unsupported .xlsx compression method (${method}).`);
    }
    aggregate += uncompSize;
  }
  return files;
}

function parseSharedStrings(xml: string): string[] {
  const out: string[] = [];
  const siMatches = xml.match(/<si\b[^>]*>[\s\S]*?<\/si>/g) ?? [];
  for (const si of siMatches) {
    const cleaned = si.replace(/<rPh\b[^>]*>[\s\S]*?<\/rPh>/gi, "");
    const parts = Array.from(cleaned.matchAll(/<t(?:\s+[^>]*)?>([\s\S]*?)<\/t>/g)).map((m) =>
      unescapeXml(m[1] ?? ""),
    );
    out.push(parts.join(""));
  }
  return out;
}

function parseDateStyleIds(xml: string): Set<number> {
  const dateFmtIds = new Set<number>([14, 15, 16, 17, 22]);
  for (const m of xml.matchAll(/<numFmt\b([^>]*?)\/?\s*>/gi)) {
    const attrs = m[1] ?? "";
    const idRaw = /\bnumFmtId\s*=\s*["'](\d+)["']/i.exec(attrs)?.[1];
    const fmtRaw = /\bformatCode\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
    if (!idRaw || !fmtRaw) continue;
    const id = Number(idRaw);
    const decoded = unescapeXml(fmtRaw[1] ?? fmtRaw[2] ?? "");
    // Strip color/locale/condition brackets ([Red], [$-409]), quoted literals ("USD"), and escaped chars before testing date tokens.
    const stripped = decoded
      .replace(/\\./g, "")
      .replace(/"[^"]*"/g, "")
      .replace(/\[[^\]]*\]/g, (tok) => (/^\[h+\]$/i.test(tok) ? "" : ""));
    if (/[ymd]/i.test(stripped) && !/\[h+\]|elapsed/i.test(decoded)) {
      dateFmtIds.add(id);
    }
  }
  const dateCellStyles = new Set<number>();
  const cellXfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/i.exec(xml)?.[1] ?? "";
  let idx = 0;
  for (const xf of cellXfs.matchAll(/<xf\b([^>]*)/gi)) {
    const attrs = xf[1] ?? "";
    const applyNumFmt = /\bapplyNumberFormat\s*=\s*["'](0|false)["']/i.test(attrs);
    const numFmtId = Number(/\bnumFmtId\s*=\s*["'](\d+)["']/i.exec(attrs)?.[1] ?? -1);
    if (!applyNumFmt && dateFmtIds.has(numFmtId)) dateCellStyles.add(idx);
    idx++;
  }
  return dateCellStyles;
}

function excelSerialToIso(serial: number, date1904: boolean): string {
  const wholeDays = Math.floor(serial);
  // Excel epoch: 1899-12-30 (accounts for Excel's 1900 leap-year bug for dates >= 1900-03-01)
  if (!Number.isSafeInteger(wholeDays) || wholeDays < 0 || wholeDays > (date1904 ? 2_957_003 : 2_958_465) || (!date1904 && wholeDays === 60))
    throw new Error("Invalid spreadsheet date.");
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, wholeDays < 60 ? 31 : 30);
  const utcMs = epoch + wholeDays * 86_400_000;
  return new Date(utcMs).toISOString().slice(0, 10);
}

export async function xlsxToCsv(bytes: ArrayBuffer): Promise<string> {
  const entries = await readZipEntries(bytes);
  const workbook = new TextDecoder().decode(entries.get("xl/workbook.xml") ?? new Uint8Array());
  const sheets = workbook.match(/<sheet\b[^>]*>/g) ?? [];
  let sheetKey: string | undefined;
  if (sheets.length) {
    const visible = sheets.find(sheet => !/\bstate\s*=\s*["'](?:veryHidden|hidden)["']/i.test(sheet));
    if (!visible) throw new Error("Workbook contains no visible worksheets.");
    const id = /\br:id\s*=\s*["']([^"']+)["']/.exec(visible)?.[1];
    const rels = new TextDecoder().decode(entries.get("xl/_rels/workbook.xml.rels") ?? new Uint8Array());
    const links = (rels.match(/<Relationship\b[^>]*>/g) ?? [])
      .filter(link => id && /\bId\s*=\s*["']([^"']+)["']/.exec(link)?.[1] === id);
    const target = /\bTarget\s*=\s*["']([^"']+)["']/.exec(links[0] ?? "")?.[1];
    if (links.length !== 1 || !target || !/^(?:\/xl\/)?worksheets\/sheet\d+\.xml$/i.test(target))
      throw new Error("Could not identify the first visible worksheet.");
    sheetKey = target.startsWith("/") ? target.slice(1) : "xl/" + target;
  } else {
    // Minimal workbooks may have worksheet entries without a sheet directory.
    sheetKey = Array.from(entries.keys())
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
    .sort((a, b) => {
      const na = Number(/sheet(\d+)\.xml$/i.exec(a)?.[1] ?? 0);
      const nb = Number(/sheet(\d+)\.xml$/i.exec(b)?.[1] ?? 0);
      return na - nb;
    })[0];
  }
  const findEntry = (key: string): Uint8Array | undefined => {
    const direct = entries.get(key);
    if (direct) return direct;
    const lower = key.toLowerCase();
    for (const [k, v] of entries) {
      if (k.toLowerCase() === lower) return v;
    }
    return undefined;
  };
  const sheetBytes = sheetKey ? findEntry(sheetKey) : undefined;
  if (!sheetKey || !sheetBytes) {
    throw new Error("No worksheet found inside this .xlsx file.");
  }
  const sharedBytes = findEntry("xl/sharedStrings.xml");
  const shared = sharedBytes ? parseSharedStrings(new TextDecoder("utf-8").decode(sharedBytes)) : [];
  const stylesBytes = findEntry("xl/styles.xml");
  const dateStyles = stylesBytes
    ? parseDateStyleIds(new TextDecoder("utf-8").decode(stylesBytes))
    : new Set<number>();
  const date1904 = /<workbookPr\b[^>]*\bdate1904="(?:1|true)"/i.test(workbook);
  const sheetXml = new TextDecoder("utf-8").decode(sheetBytes);

  const lines: string[] = [];
  const rowMatches = sheetXml.match(/<row\b[^>]*?(?:\/>|>[\s\S]*?<\/row>)/g) ?? [];
  if (rowMatches.length > 5001) throw new Error("Choose a worksheet with up to 5,000 data rows.");
  let outputSize = 0;
  const encoder = new TextEncoder();
  for (const rowXml of rowMatches) {
    if (rowXml.endsWith("/>")) continue;
    const cells: string[] = [];
    const occupied = new Set<number>();
    const cellMatches = rowXml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g);
    for (const match of cellMatches) {
      const attrs = match[1] ?? "";
      const body = match[2] ?? "";
      const ref = /\br="([A-Z]+\d+)"/i.exec(attrs)?.[1];
      const idx = ref ? colIndex(ref) : cells.length;
      const type = /\bt="([^"]+)"/i.exec(attrs)?.[1] ?? "";
      const styleIdx = Number(/\bs="(\d+)"/i.exec(attrs)?.[1] ?? -1);
      if (idx >= 256) throw new Error("Worksheet columns exceed 256.");
      if (occupied.has(idx)) throw new Error("Duplicate worksheet cell.");
      occupied.add(idx);
      if (/<f(?:\s|>|\/)/i.test(body)) throw new Error("Replace spreadsheet formulas with verified values before importing.");
      let value = "";
      if (type === "inlineStr") {
        value = Array.from(body.matchAll(/<t(?:\s+[^>]*)?>([\s\S]*?)<\/t>/g))
          .map((m) => unescapeXml(m[1] ?? ""))
          .join("");
      } else {
        const rawVal = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "";
        if (type === "s") {
          if (!/^\d+$/.test(rawVal) || Number(rawVal) >= shared.length)
            throw new Error("Invalid spreadsheet shared string reference.");
          value = shared[Number(rawVal)]!;
        } else if (type === "b") {
          value = rawVal === "1" ? "true" : "false";
        } else if ((!type || type === "n") && dateStyles.has(styleIdx) && /^\d+(?:\.\d+)?$/.test(rawVal)) {
          value = excelSerialToIso(Number(rawVal), date1904);
        } else {
          value = unescapeXml(rawVal);
        }
      }
      while (cells.length <= idx) cells.push("");
      // A single shared string can be referenced hundreds of times in one row.
      if (value.length > 2_000_000 - outputSize) throw new Error("Worksheet exceeds the 2 MB import limit.");
      cells[idx] = csvCell(value);
      outputSize += encoder.encode(cells[idx]).byteLength;
      if (outputSize > 2_000_000) throw new Error("Worksheet exceeds the 2 MB import limit.");
    }
    if (cells.some((c) => c.trim() !== "")) {
      const line = cells.join(",");
      outputSize += cells.length - 1 + (lines.length ? 1 : 0);
      if (outputSize > 2_000_000) throw new Error("Worksheet exceeds the 2 MB import limit.");
      lines.push(line);
    }
  }
  if (!lines.length) throw new Error("Worksheet contains no data rows.");
  return lines.join("\n");
}
