import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { decodeTextWithFallback, xlsxToCsv } from "./xlsx.js";

function buildMinimalZip(entries: { name: string; data: Buffer }[]): ArrayBuffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const comp = deflateRawSync(entry.data);
    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);
    localParts.push(local, comp);

    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(entry.data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    nameBuf.copy(cd, 46);
    cdParts.push(cd);

    offset += local.length + comp.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  const full = Buffer.concat([...localParts, cdBuf, eocd]);
  return full.buffer.slice(full.byteOffset, full.byteOffset + full.byteLength);
}

describe("xlsx and multi-encoding ingestion", () => {
  it("decodes UTF-16 LE BOM and falls back to Windows-1252", () => {
    const u16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("kind,id\ninvoice,INV-1", "utf16le")]);
    expect(decodeTextWithFallback(u16.buffer.slice(u16.byteOffset, u16.byteOffset + u16.byteLength))).toBe(
      "kind,id\ninvoice,INV-1",
    );

    const win1252 = Buffer.from([0x63, 0x61, 0x66, 0xe9]); // café in Windows-1252
    expect(decodeTextWithFallback(win1252.buffer.slice(win1252.byteOffset, win1252.byteOffset + win1252.byteLength))).toBe(
      "café",
    );
  });

  it("extracts shared strings and worksheet cells from deflated .xlsx archives", async () => {
    const styles = `<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>`;
    const shared = `<sst><si><t>kind</t></si><si><t>id</t></si><si><t>date</t></si><si><t>amount</t></si><si><t>invoice</t></si></sst>`;
    const sheet = `<worksheet><sheetData>
      <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c></row>
      <row r="2"><c r="A2" t="s"><v>4</v></c><c r="B2" t="inlineStr"><is><t>INV-99</t></is></c><c r="C2" s="1"><v>46357</v></c><c r="D2"><f>10000+5000</f><v>15000</v></c></row>
    </sheetData></worksheet>`;
    const zip = buildMinimalZip([
      { name: "xl/styles.xml", data: Buffer.from(styles, "utf8") },
      { name: "xl/sharedStrings.xml", data: Buffer.from(shared, "utf8") },
      { name: "xl/worksheets/sheet1.xml", data: Buffer.from(sheet, "utf8") },
    ]);
    const csv = await xlsxToCsv(zip);
    expect(csv).toBe("kind,id,date,amount\ninvoice,INV-99,2026-12-01,15000");
  });

  it("handles self-closing <c .../> and <row .../> tags without swallowing subsequent cells", async () => {
    const shared = `<sst><si><t>alpha</t></si><si><t>omega</t></si></sst>`;
    const sheet = `<worksheet><sheetData>
      <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" s="1"/><c r="C1" t="s"><v>1</v></c></row>
      <row r="2"/>
    </sheetData></worksheet>`;
    const zip = buildMinimalZip([
      { name: "xl/sharedStrings.xml", data: Buffer.from(shared, "utf8") },
      { name: "xl/worksheets/sheet2.xml", data: Buffer.from(sheet, "utf8") },
      { name: "xl/worksheets/sheet10.xml", data: Buffer.from(`<worksheet><sheetData><row r="1"><c r="A1"><v>999</v></c></row></sheetData></worksheet>`, "utf8") },
    ]);
    const csv = await xlsxToCsv(zip);
    expect(csv).toBe("alpha,,omega");
  });
});
