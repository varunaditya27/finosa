import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPrismaClient } from "../../infrastructure/database/client.ts";
import { DEV_USER_ID, seedDatabase } from "../../infrastructure/database/seed.ts";
import { createOutboxRepository } from "../../infrastructure/messaging/outbox.repository.ts";
import { createOutboxWorker } from "../../infrastructure/messaging/outbox.worker.ts";
import { createTestLogger } from "../../testing/test-logger.ts";
import { createAccountRepository } from "../accounts/accounts.repository.ts";
import { createAccountService } from "../accounts/accounts.service.ts";
import { createImportRepository } from "../imports/imports.repository.ts";
import { createImportService } from "../imports/imports.service.ts";
import { createTransactionRepository } from "../transactions/transactions.repository.ts";
import { createTransactionService } from "../transactions/transactions.service.ts";
import { monthlyTotalsHandlers } from "./monthly-totals.projector.ts";
import { findDifferences } from "./monthly-totals.reconcile.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || new URL(url).pathname !== "/finosa_test") {
  throw new Error("TEST_DATABASE_URL must point at the finosa_test database");
}

const db = createPrismaClient(url);
const service = createTransactionService({
  transactions: createTransactionRepository(db),
  accounts: createAccountService(createAccountRepository(db)),
});
const worker = createOutboxWorker({
  outbox: createOutboxRepository(db),
  logger: createTestLogger().logger,
  handlers: monthlyTotalsHandlers(db),
});
const drain = async () => {
  while ((await worker.runOnce()) > 0);
};

let mainId: string;
let otherId: string;
let foodId: string;
let travelId: string;

beforeAll(() => db.$connect());
afterAll(() => db.$disconnect());
beforeEach(async () => {
  await db.$executeRaw`TRUNCATE users, outbox_events, processed_events CASCADE`;
  await seedDatabase(db);
  const make = async (name: string) =>
    (await db.account.create({ data: { userId: DEV_USER_ID, name, type: "bank", openingBalanceMinor: 0n, openingBalanceDate: new Date("2026-01-01") } })).id;
  mainId = await make("Main");
  otherId = await make("Other");
  foodId = (await db.category.findFirstOrThrow({ where: { userId: DEV_USER_ID, name: "Food and groceries" } })).id;
  travelId = (await db.category.findFirstOrThrow({ where: { userId: DEV_USER_ID, kind: "expense", NOT: { id: foodId } } })).id;
});

const spend = (key: string, amountMinor: bigint, effectiveDate: string, accountId = mainId, categoryId: string | null = foodId) =>
  service.record(DEV_USER_ID, key, { accountId, kind: "expense", amountMinor, effectiveDate, description: null, categoryId });
const totals = async () =>
  (await db.monthlyTotal.findMany({ orderBy: [{ month: "asc" }, { accountId: "asc" }, { totalMinor: "asc" }] })).map((r) => ({
    account: r.accountId === mainId ? "main" : "other",
    month: r.month.toISOString().slice(0, 7),
    category: r.categoryId === foodId ? "food" : r.categoryId === travelId ? "travel" : null,
    total: r.totalMinor,
  }));

describe("from the service through the outbox, worker and projector to the totals", () => {
  it("keeps the totals equal to the ledger after recording, correcting and recategorising", async () => {
    const lunch = await spend("a", 25000n, "2026-11-30");
    await spend("b", 10000n, "2026-11-15");
    await drain();
    expect(await totals()).toEqual([{ account: "main", month: "2026-11", category: "food", total: 35000n }]);

    // moved to another account and month: the old month must lose it, the new one gain it
    await service.correct(DEV_USER_ID, "c1", lunch.id, { accountId: otherId, effectiveDate: "2026-12-01", amountMinor: 26000n });
    await drain();
    expect(await totals()).toEqual([
      { account: "main", month: "2026-11", category: "food", total: 10000n },
      { account: "other", month: "2026-12", category: "food", total: 26000n },
    ]);
    expect(await findDifferences(db)).toEqual([]);

    const replacement = await db.transaction.findFirstOrThrow({ where: { replacesId: lunch.id } });
    await service.setCategory(DEV_USER_ID, replacement.id, travelId);
    await drain();
    expect(await totals()).toEqual([
      { account: "main", month: "2026-11", category: "food", total: 10000n },
      { account: "other", month: "2026-12", category: "travel", total: 26000n },
    ]);
    expect(await findDifferences(db)).toEqual([]);
    expect(await createOutboxRepository(db).backlog()).toMatchObject({ pending: 0, processing: 0, quarantined: 0 });
  });

  it("keeps the totals equal to the ledger after an import that spans two months", async () => {
    const imports = createImportService({ imports: createImportRepository(db), accounts: createAccountService(createAccountRepository(db)) });
    await spend("a", 1000n, "2026-11-20");
    await drain();
    const csv = ["date,description,amount,direction,reference", "2026-11-30,Tea,40,expense,", "2026-12-02,Cab,90,expense,", "2026-12-03,Salary,5000,income,"].join("\n");
    await imports.commit(DEV_USER_ID, "i1", { accountId: mainId, csv, keepLines: [2, 3, 4] });
    expect(await findDifferences(db)).not.toEqual([]);
    await drain();
    expect(await findDifferences(db)).toEqual([]);
    expect((await totals()).map((r) => [r.month, r.category, r.total])).toEqual([
      ["2026-11", "food", 1000n],
      ["2026-11", null, 4000n],
      ["2026-12", null, 9000n],
      ["2026-12", null, 500000n],
    ]);
    expect(await createOutboxRepository(db).backlog()).toMatchObject({ pending: 0, processing: 0, quarantined: 0 });
  });
});
