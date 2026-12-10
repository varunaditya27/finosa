import {
  Prisma,
  type CategoryKind,
  type PrismaClient,
  type TransactionKind,
  type TransactionStatus,
} from "../../infrastructure/database/generated/client.ts";
import {
  CATEGORY_CHANGED,
  TRANSACTION_RECORDED,
  TRANSACTION_VOIDED,
  transactionEvent,
  type TransactionEventType,
} from "./transactions.events.ts";

export interface Transaction {
  id: string;
  accountId: string;
  kind: TransactionKind;
  amountMinor: bigint;
  currency: string;
  status: TransactionStatus;
  /** Calendar date, YYYY-MM-DD. */
  effectiveDate: string;
  description: string | null;
  categoryId: string | null;
  /** The voided transaction this one corrects, if any. */
  replacesId: string | null;
  /** Set on the two legs of a transfer. */
  transferId: string | null;
  /** On a transfer leg in a list: the account on the other side. */
  counterpartAccountId: string | null;
  createdAt: Date;
}

export type NewTransaction = Pick<Transaction, "accountId" | "amountMinor" | "effectiveDate" | "description" | "categoryId"> & {
  kind: "income" | "expense";
};

export interface ListFilter {
  accountId?: string;
  categoryId?: string;
  /** Only transactions that have no category. Not combined with categoryId. */
  uncategorized?: boolean;
  /** Inclusive, YYYY-MM-DD. */
  from?: string;
  to?: string;
  /** Continue after this row in the newest-first order. */
  after?: { date: string; id: string };
  limit: number;
}

export interface Totals {
  count: number;
  incomeMinor: bigint;
  expenseMinor: bigint;
}

export interface TransactionRepository {
  /** Returns null when the idempotency key is already taken for this user. */
  create(userId: string, idempotencyKey: string, input: NewTransaction): Promise<Transaction | null>;
  findByKey(userId: string, idempotencyKey: string): Promise<Transaction | null>;
  find(userId: string, id: string): Promise<Transaction | null>;
  /**
   * Voids the posted original and inserts its replacement as one all-or-nothing step.
   * "not-posted": the original was no longer posted. "key-taken": the idempotency key is already used.
   * Either way nothing was changed.
   */
  replace(
    userId: string,
    idempotencyKey: string,
    originalId: string,
    input: NewTransaction,
  ): Promise<Transaction | "not-posted" | "key-taken">;
  list(userId: string, filter: ListFilter): Promise<Transaction[]>;
  /** Over everything the filter matches, ignoring the cursor and the limit. */
  totals(userId: string, filter: ListFilter): Promise<Totals>;
  /** Sets or clears the category of a posted transaction. Null when it is missing or no longer posted. */
  updateCategory(userId: string, id: string, categoryId: string | null): Promise<Transaction | null>;
  // shortcut: categories have no module yet, move this when they get one.
  findCategory(userId: string, id: string): Promise<{ id: string; kind: CategoryKind } | null>;
}

type Row = Awaited<ReturnType<PrismaClient["transaction"]["findFirstOrThrow"]>>;

const toTransaction = (row: Row): Transaction => ({
  id: row.id,
  accountId: row.accountId,
  kind: row.kind,
  amountMinor: row.amountMinor,
  currency: row.currency,
  status: row.status,
  effectiveDate: row.effectiveDate.toISOString().slice(0, 10),
  description: row.description,
  categoryId: row.categoryId,
  replacesId: row.replacesId,
  transferId: row.transferId,
  counterpartAccountId: null,
  createdAt: row.createdAt,
});

const UNIQUE_VIOLATION = "P2002";
// Always called with the client of the database transaction that changes the ledger: both are saved or neither is.
const addEvent = (tx: Prisma.TransactionClient, eventType: TransactionEventType, userId: string, transaction: Pick<Transaction, "id" | "accountId">) => {
  const event = transactionEvent(eventType, userId, transaction);
  return tx.outboxEvent.create({
    data: { id: event.eventId, eventType: event.eventType, aggregateId: event.aggregateId, payload: event },
  });
};

/**
 * Changes a posted transaction's category and writes the event, using the client of a database transaction the caller
 * owns, so another change (such as resolving a suggestion) can be saved with it or not at all. Returns null if the
 * transaction is missing, not the user's, or not posted.
 * An event is written even when the category did not change: a missing event leaves stale totals, an extra one only costs a rebuild.
 */
export async function setCategoryIn(tx: Prisma.TransactionClient, userId: string, id: string, categoryId: string | null): Promise<Transaction | null> {
  const [updated] = await tx.transaction.updateManyAndReturn({ where: { id, userId, status: "posted" }, data: { categoryId } });
  if (!updated) return null;
  await addEvent(tx, CATEGORY_CHANGED, userId, updated);
  return toTransaction(updated);
}

const isKeyTaken = (err: unknown) => err instanceof Prisma.PrismaClientKnownRequestError && err.code === UNIQUE_VIOLATION;
const toDate = (date: string | undefined) => (date ? new Date(date) : undefined);

// What the list and its totals have in common: the filters, and none of the paging.
const filterWhere = (userId: string, { accountId, categoryId, uncategorized, from, to }: ListFilter) => ({
  userId,
  status: "posted" as const,
  accountId,
  categoryId: uncategorized ? null : categoryId,
  // A transfer has no category, so it is never "uncategorized". Across all accounts it shows once, as its sending leg.
  kind: uncategorized ? { in: ["income", "expense"] as TransactionKind[] } : accountId ? undefined : { not: "transfer_in" as const },
  effectiveDate: { gte: toDate(from), lte: toDate(to) },
});

export function createTransactionRepository(db: PrismaClient): TransactionRepository {
  return {
    async create(userId, idempotencyKey, input) {
      try {
        return await db.$transaction(async (tx) => {
          const row = await tx.transaction.create({
            data: { ...input, userId, idempotencyKey, effectiveDate: new Date(input.effectiveDate) },
          });
          const created = toTransaction(row);
          await addEvent(tx, TRANSACTION_RECORDED, userId, created);
          return created;
        });
      } catch (err) {
        if (isKeyTaken(err)) return null;
        throw err;
      }
    },
    async findByKey(userId, idempotencyKey) {
      const row = await db.transaction.findUnique({ where: { userId_idempotencyKey: { userId, idempotencyKey } } });
      return row ? toTransaction(row) : null;
    },
    async find(userId, id) {
      const row = await db.transaction.findFirst({ where: { id, userId } });
      return row ? toTransaction(row) : null;
    },
    async replace(userId, idempotencyKey, originalId, input) {
      try {
        return await db.$transaction(async (tx) => {
          // Only one concurrent caller can flip posted to voided: the others wait on the row, then match nothing.
          const [voided] = await tx.transaction.updateManyAndReturn({
            where: { id: originalId, userId, status: "posted" },
            data: { status: "voided" },
          });
          if (!voided) return "not-posted" as const;
          const row = await tx.transaction.create({
            data: {
              ...input,
              userId,
              idempotencyKey,
              replacesId: originalId,
              effectiveDate: new Date(input.effectiveDate),
            },
          });
          const replacement = toTransaction(row);
          await addEvent(tx, TRANSACTION_VOIDED, userId, voided);
          await addEvent(tx, TRANSACTION_RECORDED, userId, replacement);
          return replacement;
        });
      } catch (err) {
        // Throwing inside the callback rolled the void back too.
        if (isKeyTaken(err)) return "key-taken";
        throw err;
      }
    },
    async list(userId, filter) {
      const { after, limit } = filter;
      const rows = await db.transaction.findMany({
        where: {
          ...filterWhere(userId, filter),
          ...(after && {
            OR: [
              { effectiveDate: { lt: new Date(after.date) } },
              { effectiveDate: new Date(after.date), id: { lt: after.id } },
            ],
          }),
        },
        // uuidv7 ids sort by creation time, so id breaks ties within a day by creation order
        orderBy: [{ effectiveDate: "desc" }, { id: "desc" }],
        take: limit,
      });
      const transferIds = [...new Set(rows.flatMap((row) => (row.transferId ? [row.transferId] : [])))];
      const transfers =
        transferIds.length === 0
          ? []
          : await db.transfer.findMany({
              where: { userId, id: { in: transferIds } },
              select: { id: true, fromAccountId: true, toAccountId: true },
            });
      const byId = new Map(transfers.map((t) => [t.id, t]));
      return rows.map((row) => {
        const transfer = row.transferId ? byId.get(row.transferId) : undefined;
        const counterpart = transfer && (row.kind === "transfer_out" ? transfer.toAccountId : transfer.fromAccountId);
        return { ...toTransaction(row), counterpartAccountId: counterpart ?? null };
      });
    },
    async totals(userId, filter) {
      const groups = await db.transaction.groupBy({
        by: ["kind"],
        where: filterWhere(userId, filter),
        _sum: { amountMinor: true },
        _count: { _all: true },
      });
      const sumOf = (kind: "income" | "expense") => groups.find((g) => g.kind === kind)?._sum.amountMinor ?? 0n;
      return {
        count: groups.reduce((n, g) => n + g._count._all, 0),
        incomeMinor: sumOf("income"),
        expenseMinor: sumOf("expense"),
      };
    },
    updateCategory: (userId, id, categoryId) => db.$transaction((tx) => setCategoryIn(tx, userId, id, categoryId)),
    async findCategory(userId, id) {
      return db.category.findFirst({ where: { id, userId }, select: { id: true, kind: true } });
    },
  };
}
