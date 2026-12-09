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

/** Opening balance plus posted income and incoming transfers, minus posted expense and outgoing transfers, from the opening date on. */
export interface Balance {
  accountId: string;
  currency: string;
  balanceMinor: bigint;
  openingBalanceDate: string;
}

export interface AccountRepository {
  create(userId: string, input: NewAccount): Promise<Account>;
  list(userId: string): Promise<Account[]>;
  find(userId: string, id: string): Promise<Account | null>;
  /** With asOf (YYYY-MM-DD), counts transactions up to and including that day. */
  balance(userId: string, id: string, asOf?: string): Promise<Balance | null>;
  /** The balance of an account the caller already holds, so no second lookup is needed. */
  balanceOf(userId: string, account: Account, asOf?: string): Promise<bigint>;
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
  const find = async (userId: string, id: string) => {
    const row = await db.account.findFirst({ where: { id, userId } });
    return row ? toAccount(row) : null;
  };

  const balanceOf = async (userId: string, account: Account, asOf?: string) => {
    const totals = await db.transaction.groupBy({
      by: ["kind"],
      where: {
        accountId: account.id,
        userId,
        status: "posted",
        effectiveDate: { gte: new Date(account.openingBalanceDate), lte: asOf ? new Date(asOf) : undefined },
      },
      _sum: { amountMinor: true },
    });
    // a kind with no rows is missing from the result, and its sum is null
    const sumOf = (kind: (typeof totals)[number]["kind"]) => totals.find((t) => t.kind === kind)?._sum.amountMinor ?? 0n;
    return account.openingBalanceMinor + sumOf("income") + sumOf("transfer_in") - sumOf("expense") - sumOf("transfer_out");
  };

  return {
    find,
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
    async balance(userId, id, asOf) {
      const account = await find(userId, id);
      if (!account) return null;
      return {
        accountId: id,
        currency: account.currency,
        balanceMinor: await balanceOf(userId, account, asOf),
        openingBalanceDate: account.openingBalanceDate,
      };
    },
    balanceOf,
  };
}
