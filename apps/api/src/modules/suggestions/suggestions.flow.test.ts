import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPrismaClient } from "../../infrastructure/database/client.ts";
import { DEV_USER_ID, seedDatabase } from "../../infrastructure/database/seed.ts";
import { combineHandlers } from "../../infrastructure/messaging/combine-handlers.ts";
import { createOutboxRepository } from "../../infrastructure/messaging/outbox.repository.ts";
import { createOutboxWorker } from "../../infrastructure/messaging/outbox.worker.ts";
import { createTestLogger } from "../../testing/test-logger.ts";
import { createAccountRepository } from "../accounts/accounts.repository.ts";
import { createAccountService } from "../accounts/accounts.service.ts";
import { monthlyTotalsHandlers } from "../summaries/monthly-totals.projector.ts";
import { createTransactionRepository } from "../transactions/transactions.repository.ts";
import { createTransactionService } from "../transactions/transactions.service.ts";
import { categorySuggestionHandlers } from "./suggestions.consumer.ts";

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
  handlers: combineHandlers(monthlyTotalsHandlers(db), categorySuggestionHandlers(db)),
});

let accountId: string;

beforeAll(() => db.$connect());
afterAll(() => db.$disconnect());
beforeEach(async () => {
  await db.$executeRaw`TRUNCATE users, outbox_events, processed_events CASCADE`;
  await seedDatabase(db);
  accountId = (
    await db.account.create({
      data: { userId: DEV_USER_ID, name: "Main", type: "bank", openingBalanceMinor: 0n, openingBalanceDate: new Date("2026-01-01") },
    })
  ).id;
});

describe("one recorded transaction reaching both consumers through the worker", () => {
  it("updates the totals and stores a suggestion, and delivers the event", async () => {
    const tx = await service.record(DEV_USER_ID, "k1", {
      accountId,
      kind: "expense",
      amountMinor: 34200n,
      effectiveDate: "2026-12-01",
      description: "UPI/SWIGGY/8841/dinner",
      categoryId: null,
    });
    while ((await worker.runOnce()) > 0);

    expect(await db.monthlyTotal.findMany()).toMatchObject([{ categoryId: null, totalMinor: 34200n }]);
    expect(await db.categorySuggestion.findMany()).toMatchObject([
      { transactionId: tx.id, status: "pending", reason: 'description contains "swiggy"' },
    ]);
    expect(await db.outboxEvent.count({ where: { status: { not: "delivered" } } })).toBe(0);
  });
});
