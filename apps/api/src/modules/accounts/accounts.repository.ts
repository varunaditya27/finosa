import type { AccountType, PrismaClient } from "../../infrastructure/database/generated/client.ts";

export interface Account {
  id: string;
  name: string;
  type: AccountType;
  currency: string;
  openingBalanceMinor: bigint;
  /** Calendar date, YYYY-MM-DD. */
  openingBalanceDate: string;
  createdAt: Date;
}

export type NewAccount = Pick<Account, "name" | "type" | "openingBalanceMinor" | "openingBalanceDate">;

export interface AccountRepository {
  create(userId: string, input: NewAccount): Promise<Account>;
  list(userId: string): Promise<Account[]>;
  find(userId: string, id: string): Promise<Account | null>;
}

type Row = Awaited<ReturnType<PrismaClient["account"]["findFirstOrThrow"]>>;

const toAccount = (row: Row): Account => ({
  id: row.id,
  name: row.name,
  type: row.type,
  currency: row.currency,
  openingBalanceMinor: row.openingBalanceMinor,
  openingBalanceDate: row.openingBalanceDate.toISOString().slice(0, 10),
  createdAt: row.createdAt,
});

export function createAccountRepository(db: PrismaClient): AccountRepository {
  return {
    async create(userId, input) {
      const row = await db.account.create({
        data: { ...input, userId, openingBalanceDate: new Date(input.openingBalanceDate) },
      });
      return toAccount(row);
    },
    async list(userId) {
      // uuidv7 ids sort by creation time, so ordering by id is creation order
      const rows = await db.account.findMany({ where: { userId }, orderBy: { id: "asc" } });
      return rows.map(toAccount);
    },
    async find(userId, id) {
      const row = await db.account.findFirst({ where: { id, userId } });
      return row ? toAccount(row) : null;
    },
  };
}
