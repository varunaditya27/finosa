import { Prisma, type PrismaClient } from "../../infrastructure/database/generated/client.ts";

export interface Difference {
  userId: string;
  accountId: string;
  /** First day of the month, YYYY-MM-DD. */
  month: string;
  categoryId: string | null;
  kind: "income" | "expense";
  /** What the ledger says, or null when the ledger has nothing for this slot. */
  expected: { totalMinor: bigint; count: number } | null;
  /** What monthly_totals holds, or null when the row is missing. */
  stored: { totalMinor: bigint; count: number } | null;
}

// The same rule the projector uses for one month: posted income and expense, as in the live summary.
const ledgerGroups = Prisma.sql`
  SELECT user_id, account_id, date_trunc('month', effective_date)::date AS month, category_id, kind,
         sum(amount_minor)::bigint AS total_minor, count(*)::int AS transaction_count
  FROM transactions
  WHERE status = 'posted' AND kind IN ('income', 'expense')
  GROUP BY user_id, account_id, date_trunc('month', effective_date), category_id, kind`;

interface DifferenceRow {
  user_id: string;
  account_id: string;
  month: string;
  category_id: string | null;
  kind: "income" | "expense";
  expected_total: bigint | null;
  expected_count: number | null;
  stored_total: bigint | null;
  stored_count: number | null;
}

/**
 * Compares the ledger with monthly_totals. While events are still waiting in the outbox, a difference can just be
 * lag, so read the backlog next to the result.
 */
export async function findDifferences(db: PrismaClient): Promise<Difference[]> {
  const rows = await db.$queryRaw<DifferenceRow[]>`
    WITH ledger AS (${ledgerGroups})
    SELECT coalesce(l.user_id, m.user_id) AS user_id,
           coalesce(l.account_id, m.account_id) AS account_id,
           to_char(coalesce(l.month, m.month), 'YYYY-MM-DD') AS month,
           coalesce(l.category_id, m.category_id) AS category_id,
           coalesce(l.kind, m.kind) AS kind,
           l.total_minor AS expected_total, l.transaction_count AS expected_count,
           m.total_minor AS stored_total, m.transaction_count AS stored_count
    FROM ledger l
    FULL JOIN monthly_totals m
      ON m.user_id = l.user_id AND m.account_id = l.account_id AND m.month = l.month
     AND m.category_id IS NOT DISTINCT FROM l.category_id AND m.kind = l.kind
    WHERE l.user_id IS NULL OR m.user_id IS NULL
       OR l.total_minor <> m.total_minor OR l.transaction_count <> m.transaction_count
    ORDER BY 3, 1, 2`;
  return rows.map((r) => ({
    userId: r.user_id,
    accountId: r.account_id,
    month: r.month,
    categoryId: r.category_id,
    kind: r.kind,
    expected: r.expected_total === null ? null : { totalMinor: r.expected_total, count: r.expected_count! },
    stored: r.stored_total === null ? null : { totalMinor: r.stored_total, count: r.stored_count! },
  }));
}

/**
 * Clears and rebuilds the whole table from the ledger: replay of derived data, never of ledger writes. The table lock
 * makes a handler that writes meanwhile wait, then rebuild its own month from the ledger as usual.
 */
export async function rebuildAll(db: PrismaClient): Promise<void> {
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`LOCK TABLE monthly_totals IN EXCLUSIVE MODE`;
    await tx.monthlyTotal.deleteMany();
    await tx.$executeRaw`
      INSERT INTO monthly_totals (user_id, account_id, month, category_id, kind, total_minor, transaction_count)
      SELECT user_id, account_id, month, category_id, kind, total_minor, transaction_count FROM (${ledgerGroups}) AS ledger`;
  });
}
