import type { TxKind } from "./types";

export const MAX_FILE_BYTES = 1024 * 1024;

export type ImportedRow = { date: string; description: string; amount: bigint; kind: TxKind; reference: string | null };
export type Duplicate =
  | { method: "reference" | "same_details"; confidence: "high" | "medium"; matchesTransactionId: string }
  | { method: "same_in_file"; confidence: "low"; matchesLine: number };
export type RowError = { field: string; message: string };

/** `line` is the spreadsheet line, with the header as line 1. */
export type PreviewRow =
  | { line: number; status: "new"; row: ImportedRow }
  | { line: number; status: "duplicate"; row: ImportedRow; duplicate: Duplicate }
  | { line: number; status: "error"; errors: RowError[] };

export type ImportPreview = {
  previouslyImported: { importedAt: string } | null;
  counts: { rows: number; new: number; duplicates: number; errors: number };
  rows: PreviewRow[];
};

export type ImportBatch = {
  importedCount: number;
  skippedCount: number;
  duplicateCount: number;
  failedCount: number;
};

export const defaultKeptLines = (rows: PreviewRow[]) => rows.filter((r) => r.status === "new").map((r) => r.line);

export const toggleLine = (kept: number[], line: number) =>
  (kept.includes(line) ? kept.filter((l) => l !== line) : [...kept, line]).sort((a, b) => a - b);

export const duplicateReason = (duplicate: Duplicate) =>
  duplicate.method === "same_in_file" ? `Same as line ${duplicate.matchesLine} in this file` : "Looks like one you already have";

export const fileSizeError = (size: number | undefined) =>
  size !== undefined && size > MAX_FILE_BYTES ? "This file is larger than 1 MB. Split it into smaller files." : null;

export function importSummary({ importedCount, skippedCount, duplicateCount, failedCount }: ImportBatch) {
  const leftOut = skippedCount + duplicateCount;
  return [
    importedCount > 0 && `${importedCount} imported`,
    leftOut > 0 && `${leftOut} left out`,
    failedCount > 0 && `${failedCount} had errors`,
  ]
    .filter(Boolean)
    .join(", ");
}
