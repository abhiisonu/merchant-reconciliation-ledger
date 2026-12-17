export const header = "kind,id,reference,date,amount_paise,fee_paise";
export const maxBytes = 2_000_000;
export const fields = ["kind", "id", "reference", "date", "amount", "fee"] as const;
type Field = (typeof fields)[number];
export type Mapping = Record<Field, string> & { amountUnit: string; feeUnit: string };

const aliases: Record<Field, string[]> = {
  kind: ["kind", "type", "evidence_kind", "source_kind"],
  id: ["id", "external_id", "transaction_id", "utr", "txn_id"],
  reference: ["reference", "ref", "order_id", "reference_id", "reference_no"],
  date: ["date", "value_date", "business_date", "transaction_date", "txn_date"],
  amount: ["amount", "gross", "gross_amount", "credit", "credit_amount"],
  fee: ["fee", "fees", "payout_fee", "processing_fee"],
};

function normalize(label: string) {
  return label
    .toLowerCase()
    .replace(/₹/g, " inr ")
    .replace(/[\s.()_-]+/g, "_")
    .replace(/^_|_$/g, "");
}

export function unitFor(label: string) {
  const tokens = normalize(label).split("_");
  const paise = tokens.includes("paise");
  const inr = tokens.includes("inr") || tokens.includes("rupees");
  return paise === inr ? "" : paise ? "paise" : "inr";
}

// One physical line per record keeps server quarantine row numbers aligned.
function cells(line: string, delimiter: string, row: number) {
  const values: string[] = [];
  let i = 0;
  while (i <= line.length) {
    if (values.length === 64) throw new Error(`Row ${row} exceeds 64 columns.`);
    const quoted = line[i] === '"';
    let value = "";
    if (quoted) {
      i++;
      while (true) {
        const end = line.indexOf('"', i);
        if (end < 0) throw new Error(`Row ${row} has an unclosed quote or multiline field.`);
        value += line.slice(i, end);
        i = end + 1;
        if (line[i] !== '"') break;
        value += '"';
        i++;
      }
      if (i < line.length && line[i] !== delimiter)
        throw new Error(`Unexpected text after quote in row ${row}.`);
    } else {
      const end = line.indexOf(delimiter, i);
      value = line.slice(i, end < 0 ? line.length : end);
      if (value.includes('"')) throw new Error(`Unexpected quote in row ${row}.`);
      i += value.length;
    }
    values.push(value.trim());
    i++;
  }
  return values;
}

export function layout(source: string) {
  if (source.length > maxBytes) throw new Error("Input exceeds the 2 MB limit.");
  const line = source.split(/\r?\n/, 1)[0]!.replace(/^\uFEFF/, "");
  // The API owns canonical validation, including malformed-row quarantine.
  if (line.trim() === header && !source.includes('"')) return null;
  if (line.length > 8192) throw new Error("The header exceeds 8,192 characters.");
  const delimiter = line.includes("\t") ? "\t" : ",";
  const columns = cells(line, delimiter, 1);
  if (columns.length < 4)
    throw new Error("Supply a CSV or TSV header with ID, reference, date and amount columns.");
  const names = columns.map(normalize);
  if (columns.some((c) => c.length > 120) || names.includes("") || new Set(names).size !== names.length)
    throw new Error("Use distinct, nonblank column names up to 120 characters.");
  if (names.some((n) => /(^|[^a-z])(debit|withdrawal|dr|drcr|crdr|direction)([^a-z]|$)/.test(n)))
    throw new Error("Separate credits from debits and remove debit or direction columns before import.");
  const mapping: Mapping = {
    kind: "",
    id: "",
    reference: "",
    date: "",
    amount: "",
    fee: "",
    amountUnit: "",
    feeUnit: "",
  };
  for (const field of fields) {
    const matches = names.flatMap((name, index) => {
      const base =
        field === "amount" || field === "fee" ? name.replace(/_(paise|inr|rupees)$/, "") : name;
      return aliases[field].includes(base) ? [String(index)] : [];
    });
    if (matches.length === 1) mapping[field] = matches[0]!;
  }
  mapping.amountUnit = unitFor(mapping.amount ? columns[Number(mapping.amount)]! : "");
  mapping.feeUnit = unitFor(mapping.fee ? columns[Number(mapping.fee)]! : "");
  return {
    columns,
    delimiter,
    mapping,
    currencies: names.flatMap((name, i) => (/(^|_)currency(_code)?$/.test(name) ? [i] : [])),
  };
}

function money(text: string, unit: string, row: number, field: string) {
  const valid = unit === "paise" ? /^\d{1,19}$/ : /^\d{1,17}(?:\.\d{1,2})?$/;
  if (!valid.test(text))
    throw new Error(
      `Row ${row} · Use ${unit === "paise" ? "integer paise" : "plain INR with up to two decimal places"} for ${field}.`,
    );
  const [whole, fraction = ""] = text.split(".");
  const value =
    unit === "paise" ? BigInt(text) : BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, "0"));
  if (value > 9_223_372_036_854_775_807n)
    throw new Error(`Row ${row} · ${field} exceeds the paise limit.`);
  return value.toString();
}

export function canonicalCsv(source: string, requested?: Mapping) {
  if (new TextEncoder().encode(source).length > maxBytes)
    throw new Error("Input exceeds the 2 MB limit.");
  if (source.includes("\0")) throw new Error("Remove null characters and save as UTF-8.");
  const schema = layout(source);
  if (!schema) return source;
  const { columns, delimiter, currencies } = schema;
  const map = requested ?? schema.mapping;
  const constants = ["=invoice", "=payment", "=payout", "=bank"];
  for (const field of fields) {
    const key = map[field];
    if ((field === "kind" && constants.includes(key)) || (field === "fee" && key === "=0")) continue;
    if (!/^\d+$/.test(key) || !columns[Number(key)]) throw new Error(`Select a source for ${field}.`);
    if (field === "amount" || field === "fee") {
      const label = columns[Number(key)]!;
      const tokens = normalize(label).split(/[^a-z]+/);
      if (tokens.includes("paise") && (tokens.includes("inr") || tokens.includes("rupees")))
        throw new Error(`Clarify the conflicting units in the ${field} column name.`);
      const expected = unitFor(label);
      const unit = map[`${field}Unit`];
      if (!["paise", "inr"].includes(unit) || (expected && expected !== unit))
        throw new Error(`Confirm the correct unit for ${field}.`);
      if (/\b(usd|eur|gbp|cad|aud|jpy)\b|[$€£¥]/i.test(normalize(label).replaceAll("_", " ")))
        throw new Error("Only INR amounts and fees are supported.");
    }
  }
  if (new Set(fields.map((field) => map[field])).size !== fields.length)
    throw new Error("Choose a different source column for each field.");
  const lines = source.replace(/(?:\r?\n)$/, "").split(/\r?\n/, 5002);
  if (lines.length < 2 || lines.length > 5001) throw new Error("Use 1 to 5,000 data rows.");
  const output = [header];
  for (let i = 1; i < lines.length; i++) {
    const row = i + 1;
    if (lines[i]!.includes("\r")) throw new Error(`Row ${row} contains an unexpected carriage return.`);
    const data = cells(lines[i]!, delimiter, row);
    if (data.length !== columns.length)
      throw new Error(`Row ${row} · Expected ${columns.length} columns, found ${data.length}.`);
    if (currencies.some((index) => data[index]!.toUpperCase() !== "INR"))
      throw new Error(`Row ${row} · Only INR currency is supported.`);
    const values = fields.map((field) => {
      const key = map[field];
      if (key.startsWith("=")) return key.slice(1);
      const text = data[Number(key)]!;
      if (text.includes(",")) throw new Error(`Row ${row} · Remove commas from ${field}.`);
      if (field === "amount" || field === "fee") return money(text, map[`${field}Unit`], row, field);
      return field === "kind" ? text.toLowerCase() : text;
    });
    output.push(values.join(","));
  }
  const csv = output.join("\n");
  if (new TextEncoder().encode(csv).length > maxBytes)
    throw new Error("Mapped data exceeds the 2 MB limit.");
  return csv;
}
