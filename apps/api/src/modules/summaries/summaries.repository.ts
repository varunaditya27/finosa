import type { PrismaClient } from "../../infrastructure/database/generated/client.ts";

export interface MonthlySummary {
  incomeMinor: bigint;
  expenseMinor: bigint;
  expenseByCategory: { categoryId: string | null; name: string; amountMinor: bigint }[];
}

export interface SummaryRepository {
  /** Posted transactions dated from `from` to `to`, both inclusive (YYYY-MM-DD). */
  monthly(userId: string, range: { from: string; to: string; accountId?: string }): Promise<MonthlySummary>;
}

export function createSummaryRepository(db: PrismaClient): SummaryRepository {
  return {
    async monthly(userId, { from, to, accountId }) {
      const groups = await db.transaction.groupBy({
        by: ["kind", "categoryId"],
        where: {
          userId,
          accountId,
          status: "posted",
          effectiveDate: { gte: new Date(from), lte: new Date(to) },
        },
        _sum: { amountMinor: true },
      });

      const total = (kind: "income" | "expense") =>
        groups.filter((g) => g.kind === kind).reduce((sum, g) => sum + (g._sum.amountMinor ?? 0n), 0n);

      const expenses = groups.filter((g) => g.kind === "expense");
      const ids = expenses.flatMap((g) => (g.categoryId ? [g.categoryId] : []));
      const names = new Map(
        (await db.category.findMany({ where: { userId, id: { in: ids } } })).map((c) => [c.id, c.name]),
      );

      const expenseByCategory = expenses
        .map((g) => ({
          categoryId: g.categoryId,
          name: g.categoryId ? (names.get(g.categoryId) ?? "Unknown") : "Uncategorized",
          amountMinor: g._sum.amountMinor ?? 0n,
        }))
        .sort((a, b) => (a.amountMinor === b.amountMinor ? a.name.localeCompare(b.name) : a.amountMinor < b.amountMinor ? 1 : -1));

      return { incomeMinor: total("income"), expenseMinor: total("expense"), expenseByCategory };
    },
  };
}
