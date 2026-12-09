import { importCompleted } from "./imports.events.ts";
import { Prisma, type PrismaClient, type TransactionKind } from "../../infrastructure/database/generated/client.ts";
import type { ImportRow } from "./imports.csv.ts";

export interface ExistingTransaction {
  id: string;
  kind: TransactionKind;
  amountMinor: bigint;
  /** Calendar date, YYYY-MM-DD. */
  effectiveDate: string;
  description: string | null;
  sourceReference: string | null;
}

export interface Batch {
  id: string;
  accountId: string;
  fileChecksum: string;
  rowCount: number;
  importedCount: number;
  skippedCount: number;
  duplicateCount: number;
  failedCount: number;
  createdAt: Date;
  /** Spreadsheet lines of the rows this batch saved, ascending. */
  keptLines: number[];
}

export type NewBatch = Omit<Batch, "id" | "createdAt" | "keptLines"> & { rows: { line: number; row: ImportRow }[] };

const UNIQUE_VIOLATION = "P2002";

export interface ImportRepository {
  /** Posted transactions of the account that fall inside the date range or carry one of the references, oldest first. */
  findExisting(
    userId: string,
    accountId: string,
    range: { from: string; to: string },
    references: string[],
  ): Promise<ExistingTransaction[]>;
  /** The latest earlier batch of this exact file in this account. */
  findBatchByChecksum(userId: string, accountId: string, checksum: string): Promise<{ createdAt: Date } | null>;
  findBatchByKey(userId: string, idempotencyKey: string): Promise<Batch | null>;
  /** Saves the batch and its rows together, or nothing. Null when the key is already taken. */
  createBatch(userId: string, idempotencyKey: string, input: NewBatch): Promise<Batch | null>;
}

const batchSelect = {
  id: true,
  accountId: true,
  fileChecksum: true,
  rowCount: true,
  importedCount: true,
  skippedCount: true,
  duplicateCount: true,
  failedCount: true,
  createdAt: true,
  transactions: { select: { sourceRow: true }, orderBy: { sourceRow: "asc" } },
} as const;

const toBatch = ({ transactions, ...batch }: Prisma.ImportBatchGetPayload<{ select: typeof batchSelect }>): Batch => ({
  ...batch,
  keptLines: transactions.map((tx) => tx.sourceRow!),
});

export function createImportRepository(db: PrismaClient): ImportRepository {
  return {
    async findExisting(userId, accountId, { from, to }, references) {
      const rows = await db.transaction.findMany({
        where: {
          userId,
          accountId,
          status: "posted",
          OR: [{ effectiveDate: { gte: new Date(from), lte: new Date(to) } }, { sourceReference: { in: references } }],
        },
        select: { id: true, kind: true, amountMinor: true, effectiveDate: true, description: true, sourceReference: true },
        orderBy: { id: "asc" },
      });
      return rows.map((row) => ({ ...row, effectiveDate: row.effectiveDate.toISOString().slice(0, 10) }));
    },
    findBatchByChecksum: (userId, accountId, checksum) =>
      db.importBatch.findFirst({
        where: { userId, accountId, fileChecksum: checksum },
        select: { createdAt: true },
        orderBy: { createdAt: "desc" },
      }),
    async findBatchByKey(userId, idempotencyKey) {
      const batch = await db.importBatch.findUnique({
        where: { userId_idempotencyKey: { userId, idempotencyKey } },
        select: batchSelect,
      });
      return batch && toBatch(batch);
    },
    async createBatch(userId, idempotencyKey, { rows, ...counts }) {
      try {
        return await db.$transaction(async (tx) => {
          const batch = await tx.importBatch.create({ data: { ...counts, userId, idempotencyKey }, select: { id: true } });
          await tx.transaction.createMany({
            data: rows.map(({ line, row }) => ({
              userId,
              accountId: counts.accountId,
              kind: row.kind,
              amountMinor: row.amountMinor,
              effectiveDate: new Date(row.date),
              description: row.description,
              origin: "csv" as const,
              importBatchId: batch.id,
              sourceReference: row.reference,
              sourceRow: line,
            })),
          });
          // Same database transaction as the rows above. A commit that keeps no rows changes no totals, so it needs no event.
          if (rows.length > 0) {
            const event = importCompleted(userId, { id: batch.id, accountId: counts.accountId });
            await tx.outboxEvent.create({
              data: { id: event.eventId, eventType: event.eventType, aggregateId: event.aggregateId, payload: event },
            });
          }
          return toBatch(await tx.importBatch.findUniqueOrThrow({ where: { id: batch.id }, select: batchSelect }));
        });
      } catch (err) {
        // Another request with the same key won; the whole transaction rolled back.
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === UNIQUE_VIOLATION) return null;
        throw err;
      }
    },
  };
}
