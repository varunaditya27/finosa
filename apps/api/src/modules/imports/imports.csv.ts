import { CsvError, parse } from "csv-parse/sync";
import { invalidField } from "../../infrastructure/http/request-body.ts";
import { rupeesToMinor } from "../../shared/money.ts";

export const MAX_IMPORT_ROWS = 1000;
const MAX_DESCRIPTION_LENGTH = 200;
const REQUIRED_COLUMNS = ["date", "description", "amount", "direction"];

export type ImportRow = {
  date: string;
  description: string;
  amountMinor: bigint;
  kind: "income" | "expense";
  reference: string | null;
};
export type RowError = { field: string; message: string };
export type RowResult = { line: number; row: ImportRow } | { line: number; errors: RowError[] };

type ParsedLine = { record: string[]; info: { lines: number; invalid_field_length: number } };

// Accepts 2026-03-04 or 04/03/2026 (day first). Returns the ISO form, or null when the text is not a real date.
function readDate(text: string): string | null {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const dayFirst = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text);
  const parts = iso ? [iso[1]!, iso[2]!, iso[3]!] : dayFirst ? [dayFirst[3]!, dayFirst[2]!, dayFirst[1]!] : null;
  if (!parts) return null;
  const [year, month, day] = parts.map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  const real = date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return real ? parts.join("-") : null;
}

function checkRow({ record, info }: ParsedLine, column: Map<string, number>, width: number): RowResult {
  const line = info.lines;
  if (info.invalid_field_length > 0) {
    return { line, errors: [{ field: "row", message: `Expected ${width} fields but found ${record.length}.` }] };
  }
  const cell = (name: string) => record[column.get(name)!] ?? "";
  const errors: RowError[] = [];

  const date = readDate(cell("date"));
  if (!date) errors.push({ field: "date", message: "Use a real date written as 2026-03-04 or 04/03/2026." });

  const description = cell("description");
  if (description === "" || description.length > MAX_DESCRIPTION_LENGTH) {
    errors.push({ field: "description", message: `Write 1 to ${MAX_DESCRIPTION_LENGTH} characters.` });
  }

  const amountMinor = rupeesToMinor(cell("amount"));
  if (amountMinor === null) {
    errors.push({ field: "amount", message: "Use a number above zero with at most 2 decimals, like 1250.50." });
  }

  const direction = cell("direction").toLowerCase();
  if (direction !== "income" && direction !== "expense") {
    errors.push({ field: "direction", message: "Write income or expense." });
  }

  if (errors.length > 0 || !date || amountMinor === null || (direction !== "income" && direction !== "expense")) {
    return { line, errors };
  }
  const reference = column.has("reference") ? cell("reference") : "";
  return { line, row: { date, description, amountMinor, kind: direction, reference: reference || null } };
}

export function readCsv(text: string): RowResult[] {
  let records: ParsedLine[];
  try {
    // csv-parse's types have no overload for info: true without columns, so the shape is stated here.
    records = parse(text, {
      bom: true,
      trim: true,
      skip_empty_lines: true,
      relax_column_count: true,
      info: true,
    }) as unknown as ParsedLine[];
  } catch (error) {
    if (error instanceof CsvError) throw invalidField("file", `The file is not valid CSV: ${error.message}`);
    throw error;
  }

  const [header, ...rows] = records;
  if (!header) throw invalidField("file", "The file is empty.");

  const column = new Map<string, number>();
  header.record.forEach((name, index) => {
    const key = name.toLowerCase();
    if (column.has(key)) throw invalidField("file", `The column "${key}" appears more than once.`);
    column.set(key, index);
  });
  const missing = REQUIRED_COLUMNS.filter((name) => !column.has(name));
  if (missing.length > 0) throw invalidField("file", `Missing column: ${missing.join(", ")}.`);

  if (rows.length === 0) throw invalidField("file", "The file has a header but no rows.");
  if (rows.length > MAX_IMPORT_ROWS) throw invalidField("file", `The file has more than ${MAX_IMPORT_ROWS} rows.`);

  return rows.map((row) => checkRow(row, column, header.record.length));
}
