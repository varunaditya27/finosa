import {
  Prisma,
  type CategoryKind,
  type PrismaClient,
  type TransactionKind,
  type TransactionStatus,
} from "../../infrastructure/database/generated/client.ts";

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
  createdAt: Date;
}

export type NewTransaction = Pick<
  Transaction,
  "accountId" | "kind" | "amountMinor" | "effectiveDate" | "description" | "categoryId"
>;

export interface ListFilter {
  accountId?: string;
  categoryId?: string;
  /** Inclusive, YYYY-MM-DD. */
  from?: string;
  to?: string;
  /** Continue after this row in the newest-first order. */
  after?: { date: string; id: string };
  limit: number;
}

export interface TransactionRepository {
  /** Returns null when the idempotency key is already taken for this user. */
  create(userId: string, idempotencyKey: string, input: NewTransaction): Promise<Transaction | null>;
  findByKey(userId: string, idempotencyKey: string): Promise<Transaction | null>;
  list(userId: string, filter: ListFilter): Promise<Transaction[]>;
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
  createdAt: row.createdAt,
});

const UNIQUE_VIOLATION = "P2002";
const toDate = (date: string | undefined) => (date ? new Date(date) : undefined);

export function createTransactionRepository(db: PrismaClient): TransactionRepository {
  return {
    async create(userId, idempotencyKey, input) {
      try {
        const row = await db.transaction.create({
          data: { ...input, userId, idempotencyKey, effectiveDate: new Date(input.effectiveDate) },
        });
        return toTransaction(row);
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === UNIQUE_VIOLATION) return null;
        throw err;
      }
    },
    async findByKey(userId, idempotencyKey) {
      const row = await db.transaction.findUnique({ where: { userId_idempotencyKey: { userId, idempotencyKey } } });
      return row ? toTransaction(row) : null;
    },
    async list(userId, { accountId, categoryId, from, to, after, limit }) {
      const rows = await db.transaction.findMany({
        where: {
          userId,
          status: "posted",
          accountId,
          categoryId,
          effectiveDate: { gte: toDate(from), lte: toDate(to) },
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
      return rows.map(toTransaction);
    },
    async findCategory(userId, id) {
      return db.category.findFirst({ where: { id, userId }, select: { id: true, kind: true } });
    },
  };
}
