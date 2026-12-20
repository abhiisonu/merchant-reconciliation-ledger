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
      <row r="2"><c r="A2" t="s"><v>4</v></c><c r="B2" t="inlineStr"><is><t>INV-99</t></is></c><c r="C2" s="1"><v>46357</v></c><c r="D2"><v>15000</v></c></row>
    </sheetData></worksheet>`;
    const zip = buildMinimalZip([
      { name: "xl/styles.xml", data: Buffer.from(styles, "utf8") },
      { name: "xl/sharedStrings.xml", data: Buffer.from(shared, "utf8") },
      { name: "xl/worksheets/sheet1.xml", data: Buffer.from(sheet, "utf8") },
    ]);
    const csv = await xlsxToCsv(zip);
    expect(csv).toBe("kind,id,date,amount\ninvoice,INV-99,2026-12-01,15000");
  });

  it("rejects unbounded sparse coordinates and cached formula values", async () => {
    for (const cell of ['<c r="ZZZZZZZ1"><v>1</v></c>', '<c r="A1"><f>1+1</f><v>2</v></c>']) {
      const zip = buildMinimalZip([{name:"xl/worksheets/sheet1.xml",data:Buffer.from(`<worksheet><row>${cell}</row></worksheet>`)}]);
      await expect(xlsxToCsv(zip)).rejects.toThrow(/columns exceed|formulas/);
    }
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

it("respects the workbook epoch and rejects impossible calendar days", async () => {
  function date(serial: number, epoch: boolean) {
    return xlsxToCsv(buildMinimalZip([
      { name: "xl/styles.xml", data: Buffer.from('<styleSheet><cellXfs><xf numFmtId="14"/></cellXfs></styleSheet>') },
      { name: "xl/workbook.xml", data: Buffer.from('<workbook><workbookPr date1904="' + Number(epoch) + '"/></workbook>') },
      { name: "xl/worksheets/sheet1.xml", data: Buffer.from('<worksheet><row><c t="n" s="0"><v>' + serial + '</v></c></row></worksheet>') },
    ]));
  }
  await expect(date(0, true)).resolves.toBe("1904-01-01");
  await expect(date(60, false)).rejects.toThrow(/date/);
  await expect(date(2957004, true)).rejects.toThrow(/date/);
});

it("bounds aggregate workbook inflation and repeated shared strings", async () => {
  const sheet = "xl/worksheets/sheet1.xml";
  await expect(xlsxToCsv(buildMinimalZip([
    { name: "xl/styles.xml", data: Buffer.alloc(5_000_001, 32) },
    { name: sheet, data: Buffer.alloc(5_000_000, 32) },
  ]))).rejects.toThrow(/workbook safety limit/);
  const cells = '<c t="s"><v>0</v></c>'.repeat(100);
  await expect(xlsxToCsv(buildMinimalZip([
    { name: "xl/sharedStrings.xml", data: Buffer.from("<sst><si><t>" + "x".repeat(21000) + "</t></si></sst>") },
    { name: sheet, data: Buffer.from("<worksheet><row>" + cells + "</row></worksheet>") },
  ]))).rejects.toThrow(/2 MB/);
});

it("refuses ambiguous cell addresses and broken string references", async () => {
  for (const cells of ['<c r="A1"/><c r="A1"/>', '<c t="s"><v>2</v></c>']) {
    await expect(xlsxToCsv(buildMinimalZip([
      { name: "xl/worksheets/sheet1.xml", data: Buffer.from("<worksheet><row>" + cells + "</row></worksheet>") },
    ]))).rejects.toThrow(/Duplicate worksheet cell|shared string reference/);
  }
});

it("uses the first visible sheet in workbook order", async () => {
  const zip = buildMinimalZip([
    {name:"xl/workbook.xml", data:Buffer.from('<workbook><sheets><sheet state="hidden" r:id="r1"/><sheet r:id="r3"/><sheet r:id="r2"/></sheets></workbook>')},
    {name:"xl/_rels/workbook.xml.rels", data:Buffer.from('<Relationships><Relationship Id="r3" Target="worksheets/sheet3.xml"/></Relationships>')},
    ...[1,2,3].map(n => ({name:"xl/worksheets/sheet"+n+".xml",data:Buffer.from("<worksheet><row><c><v>"+n+"</v></c></row></worksheet>")})),
  ]);
  await expect(xlsxToCsv(zip)).resolves.toBe("3");
});

it("keeps accounting formats with color brackets or quoted labels numeric and decodes numeric entities", async () => {
  const styles =
    '<styleSheet><numFmts count="2">' +
    '<numFmt numFmtId="164" formatCode="&#8377;#,##0.00;[Red]-&#8377;#,##0.00"/>' +
    '<numFmt formatCode=\'0.00 "USD"\' numFmtId="165"/>' +
    '</numFmts><cellXfs count="3">' +
    '<xf numFmtId="0"/>' +
    '<xf numFmtId="164"/>' +
    '<xf numFmtId="165"/>' +
    '<xf numFmtId="14" applyNumberFormat="0"/>' +
    '</cellXfs></styleSheet>';
  const zip = buildMinimalZip([
    { name: "xl/styles.xml", data: Buffer.from(styles) },
    {
      name: "xl/sharedStrings.xml",
      data: Buffer.from('<sst><si><t>&#8377;ok&#x26;lt;</t><rPh><t>PHONETIC</t></rPh></si></sst>'),
    },
    {
      name: "xl/worksheets/Sheet1.xml",
      data: Buffer.from(
        '<worksheet><row><c s="1"><v>1000</v></c><c s="2"><v xml:space="preserve">250</v></c><c s="3"><v>42</v></c><c t="s"><v>0</v></c></row></worksheet>',
      ),
    },
  ]);
  await expect(xlsxToCsv(zip)).resolves.toBe("1000,250,42,₹ok&lt;");
});
