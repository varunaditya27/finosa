import { createHash } from "node:crypto";
import { HttpError } from "../../infrastructure/http/http-error.ts";
import { invalidField } from "../../infrastructure/http/request-body.ts";
import type { AccountService } from "../accounts/accounts.service.ts";
import { readCsv, type ImportRow, type RowError } from "./imports.csv.ts";
import type { Batch, ImportRepository } from "./imports.repository.ts";

export const MAX_FILE_BYTES = 1024 * 1024;

export type Duplicate =
  | { method: "reference"; confidence: "high"; matchesTransactionId: string }
  | { method: "same_details"; confidence: "medium"; matchesTransactionId: string }
  | { method: "same_in_file"; confidence: "low"; matchesLine: number };

export type PreviewRow =
  | { line: number; status: "new"; row: ImportRow }
  | { line: number; status: "duplicate"; row: ImportRow; duplicate: Duplicate }
  | { line: number; status: "error"; errors: RowError[] };

export interface Preview {
  fileChecksum: string;
  previouslyImported: { importedAt: Date } | null;
  counts: { rows: number; new: number; duplicates: number; errors: number };
  rows: PreviewRow[];
}

const normalize = (description: string) => description.trim().toLowerCase().replace(/\s+/g, " ");
const detailsKey = (kind: string, amountMinor: bigint, date: string, description: string) =>
  [kind, amountMinor, date, normalize(description)].join("|");

const checksumOf = (csv: string) => createHash("sha256").update(csv, "utf8").digest("hex");

// The batch remembers its account, its file and the lines it saved, which is all a request is made of.
function replay(stored: Batch, input: { accountId: string; csv: string; keepLines: number[] }): Batch {
  const lines = [...new Set(input.keepLines)].sort((a, b) => a - b);
  const same =
    stored.accountId === input.accountId &&
    stored.fileChecksum === checksumOf(input.csv) &&
    stored.keptLines.length === lines.length &&
    stored.keptLines.every((line, i) => line === lines[i]);
  if (same) return stored;
  throw new HttpError(422, "Unprocessable Content", {
    detail: "This Idempotency-Key was already used with a different request.",
  });
}

export function createImportService(deps: { imports: ImportRepository; accounts: AccountService }) {
  const { imports, accounts } = deps;

  async function analyze(userId: string, input: { accountId: string; csv: string }) {
    // An account that is missing and one that belongs to someone else look identical on purpose.
    if (!(await accounts.get(userId, input.accountId))) throw invalidField("accountId", "unknown account");
    if (Buffer.byteLength(input.csv, "utf8") > MAX_FILE_BYTES) throw invalidField("file", "The file is larger than 1 MB.");

    const results = readCsv(input.csv);
    const good = results.flatMap((result) => ("row" in result ? [result.row] : []));

    const byReference = new Map<string, string>();
    const byDetails = new Map<string, string>();
    if (good.length > 0) {
      const dates = good.map((row) => row.date).sort();
      const references = good.flatMap((row) => (row.reference ? [row.reference] : []));
      const existing = await imports.findExisting(
        userId,
        input.accountId,
        { from: dates[0]!, to: dates.at(-1)! },
        references,
      );
      for (const tx of existing) {
        if (tx.sourceReference && !byReference.has(tx.sourceReference)) byReference.set(tx.sourceReference, tx.id);
        const key = detailsKey(tx.kind, tx.amountMinor, tx.effectiveDate, tx.description ?? "");
        if (!byDetails.has(key)) byDetails.set(key, tx.id);
      }
    }

    const firstLineOf = new Map<string, number>();
    const rows = results.map((result): PreviewRow => {
      if ("errors" in result) return { line: result.line, status: "error", errors: result.errors };
      const { line, row } = result;

      const key = detailsKey(row.kind, row.amountMinor, row.date, row.description);
      const sameReference = row.reference ? byReference.get(row.reference) : undefined;
      const sameDetails = byDetails.get(key);
      const earlierLine = firstLineOf.get(key);
      if (earlierLine === undefined) firstLineOf.set(key, line);

      if (sameReference) {
        return { line, status: "duplicate", row, duplicate: { method: "reference", confidence: "high", matchesTransactionId: sameReference } };
      }
      if (sameDetails) {
        return { line, status: "duplicate", row, duplicate: { method: "same_details", confidence: "medium", matchesTransactionId: sameDetails } };
      }
      if (earlierLine !== undefined) {
        return { line, status: "duplicate", row, duplicate: { method: "same_in_file", confidence: "low", matchesLine: earlierLine } };
      }
      return { line, status: "new", row };
    });

    return rows;
  }

  async function preview(userId: string, input: { accountId: string; csv: string }): Promise<Preview> {
    const rows = await analyze(userId, input);
    const fileChecksum = checksumOf(input.csv);
    const earlier = await imports.findBatchByChecksum(userId, input.accountId, fileChecksum);
    const count = (status: PreviewRow["status"]) => rows.filter((row) => row.status === status).length;
    return {
      fileChecksum,
      previouslyImported: earlier ? { importedAt: earlier.createdAt } : null,
      counts: { rows: rows.length, new: count("new"), duplicates: count("duplicate"), errors: count("error") },
      rows,
    };
  }

  async function commit(
    userId: string,
    idempotencyKey: string,
    input: { accountId: string; csv: string; keepLines: number[] },
  ): Promise<Batch> {
    const done = await imports.findBatchByKey(userId, idempotencyKey);
    if (done) return replay(done, input);

    const rows = await analyze(userId, input);
    const kept = new Set(input.keepLines);
    const importable = new Map(rows.flatMap((row) => (row.status === "error" ? [] : [[row.line, row.row] as const])));
    const unusable = input.keepLines.find((line) => !importable.has(line));
    if (unusable !== undefined) throw invalidField("keepLines", `line ${unusable} is not a row that can be imported`);

    const count = (status: PreviewRow["status"]) => rows.filter((row) => row.status === status && !kept.has(row.line)).length;
    const created = await imports.createBatch(userId, idempotencyKey, {
      accountId: input.accountId,
      fileChecksum: checksumOf(input.csv),
      rowCount: rows.length,
      importedCount: kept.size,
      skippedCount: count("new"),
      duplicateCount: count("duplicate"),
      failedCount: rows.filter((row) => row.status === "error").length,
      rows: [...kept].sort((a, b) => a - b).map((line) => ({ line, row: importable.get(line)! })),
    });
    if (created) return created;

    // A request with the same key won the race between our lookup and our insert.
    const winner = await imports.findBatchByKey(userId, idempotencyKey);
    if (!winner) throw new Error("idempotency key is taken but no import batch was found");
    return replay(winner, input);
  }

  return { preview, commit };
}

export type ImportService = ReturnType<typeof createImportService>;
