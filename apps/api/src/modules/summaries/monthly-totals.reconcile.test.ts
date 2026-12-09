import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPrismaClient } from "../../infrastructure/database/client.ts";
import { DEV_USER_ID, seedDatabase } from "../../infrastructure/database/seed.ts";
import type { OutboxEvent } from "../../infrastructure/messaging/outbox.worker.ts";
import { createMonthlyTotalsProjector } from "./monthly-totals.projector.ts";
import { findDifferences, rebuildAll } from "./monthly-totals.reconcile.ts";
import { createSummaryRepository } from "./summaries.repository.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || new URL(url).pathname !== "/finosa_test") {
  throw new Error("TEST_DATABASE_URL must point at the finosa_test database");
}

const db = createPrismaClient(url);
const handle = createMonthlyTotalsProjector(db);
let accountId: string;
let foodId: string;
let travelId: string;

const add = (kind: "income" | "expense", amount: bigint, date: string, categoryId: string | null) =>
  db.transaction.create({ data: { userId: DEV_USER_ID, accountId, kind, amountMinor: amount, effectiveDate: new Date(date), categoryId } });

const recorded = (tx: { id: string; accountId: string }): OutboxEvent => {
  const id = crypto.randomUUID();
  return {
    id,
    eventType: "transaction.recorded.v1",
    payload: { eventId: id, schemaVersion: 1, payload: { transactionId: tx.id, userId: DEV_USER_ID, accountId: tx.accountId } },
  };
};

async function seedLedger() {
  const txs = [
    await add("expense", 1200n, "2026-12-02", foodId),
    await add("expense", 800n, "2026-12-09", foodId),
    await add("expense", 5000n, "2026-12-11", travelId),
    await add("expense", 300n, "2026-12-12", null),
    await add("income", 90000n, "2026-12-01", null),
    await add("expense", 450n, "2026-11-28", foodId),
  ];
  for (const tx of txs) await handle(recorded(tx));
  return txs;
}
const stored = () => db.monthlyTotal.findMany({ orderBy: [{ month: "asc" }, { kind: "asc" }, { totalMinor: "asc" }] });

beforeAll(() => db.$connect());
afterAll(() => db.$disconnect());
beforeEach(async () => {
  await db.$executeRaw`TRUNCATE users, outbox_events, processed_events CASCADE`;
  await seedDatabase(db);
  accountId = (await db.account.create({ data: { userId: DEV_USER_ID, name: "Main", type: "bank", openingBalanceMinor: 0n, openingBalanceDate: new Date("2026-01-01") } })).id;
  const category = (name: string) => db.category.findFirstOrThrow({ where: { userId: DEV_USER_ID, name } }).then((c) => c.id);
  foodId = await category("Food and groceries");
  travelId = (await db.category.findFirstOrThrow({ where: { userId: DEV_USER_ID, kind: "expense", NOT: { id: foodId } } })).id;
});

describe("finding differences between the ledger and monthly_totals", () => {
  it("finds none when every event has been handled", async () => {
    await seedLedger();
    expect(await findDifferences(db)).toEqual([]);
  });

  it("reports a wrong total with both numbers", async () => {
    await seedLedger();
    const row = (await stored()).find((r) => r.totalMinor === 2000n)!;
    await db.monthlyTotal.update({ where: { id: row.id }, data: { totalMinor: 1999n } });
    expect(await findDifferences(db)).toMatchObject([{ accountId, month: "2026-12-01", categoryId: foodId, kind: "expense", expected: { totalMinor: 2000n, count: 2 }, stored: { totalMinor: 1999n, count: 2 } }]);
  });

  it("reports a row that is missing", async () => {
    await seedLedger();
    const row = (await stored()).find((r) => r.kind === "income")!;
    await db.monthlyTotal.delete({ where: { id: row.id } });
    expect(await findDifferences(db)).toMatchObject([{ kind: "income", categoryId: null, expected: { totalMinor: 90000n, count: 1 }, stored: null }]);
  });

  it("reports a stored row the ledger does not support", async () => {
    await seedLedger();
    await db.monthlyTotal.create({ data: { userId: DEV_USER_ID, accountId, month: new Date("2026-10-01"), kind: "expense", totalMinor: 70n, transactionCount: 1 } });
    expect(await findDifferences(db)).toMatchObject([{ month: "2026-10-01", expected: null, stored: { totalMinor: 70n, count: 1 } }]);
  });
});

describe("rebuilding everything", () => {
  it("restores corrupted, missing and extra rows", async () => {
    await seedLedger();
    const rows = await stored();
    await db.monthlyTotal.update({ where: { id: rows[0]!.id }, data: { totalMinor: 1n } });
    await db.monthlyTotal.delete({ where: { id: rows[1]!.id } });
    await db.monthlyTotal.create({ data: { userId: DEV_USER_ID, accountId, month: new Date("2026-10-01"), kind: "expense", totalMinor: 70n, transactionCount: 1 } });
    expect(await findDifferences(db)).not.toEqual([]);
    await rebuildAll(db);
    expect(await findDifferences(db)).toEqual([]);
  });

  it("gives the same table as handling the events one by one, and again when run twice", async () => {
    await seedLedger();
    const byEvents = (await stored()).map(({ id: _id, ...rest }) => rest);
    await rebuildAll(db);
    await rebuildAll(db);
    expect((await stored()).map(({ id: _id, ...rest }) => rest)).toEqual(byEvents);
  });

  it("stays correct when events are handled while it runs", async () => {
    await seedLedger();
    const more = await Promise.all(Array.from({ length: 6 }, (_, i) => add("expense", BigInt(100 + i), "2026-12-05", foodId)));
    await Promise.all([rebuildAll(db), ...more.map((tx) => handle(recorded(tx)))]);
    expect(await findDifferences(db)).toEqual([]);
  });
});

describe("agreeing with the live monthly summary", () => {
  it("gives the same income, expense and expense by category for a month", async () => {
    await seedLedger();
    const live = await createSummaryRepository(db).monthly(DEV_USER_ID, { from: "2026-12-01", to: "2026-12-31" });
    const rows = (await stored()).filter((r) => r.month.toISOString().startsWith("2026-12"));
    const sum = (kind: string) => rows.filter((r) => r.kind === kind).reduce((total, r) => total + r.totalMinor, 0n);
    expect(sum("income")).toBe(live.incomeMinor);
    expect(sum("expense")).toBe(live.expenseMinor);
    const byCategory = new Map(rows.filter((r) => r.kind === "expense").map((r) => [r.categoryId, r.totalMinor]));
    expect(byCategory.size).toBe(live.expenseByCategory.length);
    for (const c of live.expenseByCategory) expect(byCategory.get(c.categoryId)).toBe(c.amountMinor);
  });
});
