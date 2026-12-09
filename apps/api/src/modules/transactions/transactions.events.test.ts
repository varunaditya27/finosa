import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createEventBus, type EventBus } from "../../infrastructure/events/event-bus.ts";
import { createTestLogger } from "../../testing/test-logger.ts";
import { createPrismaClient } from "../../infrastructure/database/client.ts";
import { DEV_USER_ID, seedDatabase } from "../../infrastructure/database/seed.ts";
import { createAccountRepository } from "../accounts/accounts.repository.ts";
import { createAccountService } from "../accounts/accounts.service.ts";
import { createTransactionRepository } from "./transactions.repository.ts";
import { createTransactionService } from "./transactions.service.ts";
import { TRANSACTION_RECORDED, type TransactionRecordedV1 } from "./transactions.events.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || new URL(url).pathname !== "/finosa_test") {
  throw new Error("TEST_DATABASE_URL must point at the finosa_test database");
}

const db = createPrismaClient(url);
const accounts = createAccountService(createAccountRepository(db));
let accountId: string;
let events: EventBus;
let logged: ReturnType<typeof createTestLogger>;
let seen: TransactionRecordedV1[];

const service = () => createTransactionService({ transactions: createTransactionRepository(db), accounts, events });
const input = (over = {}) => ({
  accountId,
  kind: "expense" as const,
  amountMinor: 25000n,
  effectiveDate: "2026-12-01",
  description: "Lunch",
  categoryId: null,
  ...over,
});

beforeAll(() => db.$connect());
afterAll(() => db.$disconnect());
beforeEach(async () => {
  await db.$executeRaw`TRUNCATE users CASCADE`;
  await seedDatabase(db);
  accountId = (
    await db.account.create({
      data: { userId: DEV_USER_ID, name: "Main", type: "bank", openingBalanceMinor: 0n, openingBalanceDate: new Date("2026-01-01") },
    })
  ).id;
  logged = createTestLogger();
  events = createEventBus(logged.logger);
  seen = [];
  events.subscribe(TRANSACTION_RECORDED, (e: TransactionRecordedV1) => void seen.push(e));
});

describe("transaction.recorded.v1", () => {
  it("is published once after a successful record, with ids only", async () => {
    const created = await service().record(DEV_USER_ID, "k1", input());
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      eventType: TRANSACTION_RECORDED,
      schemaVersion: 1,
      aggregateId: created.id,
      payload: { transactionId: created.id, userId: DEV_USER_ID, accountId },
    });
    expect(Object.keys(seen[0]!.payload).sort()).toEqual(["accountId", "transactionId", "userId"]);
  });

  it("is not published again when the same request is replayed", async () => {
    await service().record(DEV_USER_ID, "k1", input());
    await service().record(DEV_USER_ID, "k1", input());
    expect(seen).toHaveLength(1);
  });

  it("is not published when validation fails", async () => {
    await expect(service().record(DEV_USER_ID, "k1", input({ accountId: "00000000-0000-7000-8000-0000000000ff" }))).rejects.toThrow();
    expect(seen).toHaveLength(0);
  });

  it("does not fail the request when a listener throws", async () => {
    events.subscribe(TRANSACTION_RECORDED, () => {
      throw new Error("listener broke");
    });
    const created = await service().record(DEV_USER_ID, "k1", input());
    expect(created.id).toBeTruthy();
    expect(await db.transaction.count()).toBe(1);
    expect(logged.lines.some((l) => l.msg === "an event listener failed")).toBe(true);
  });

  it("still runs the listeners after one that throws", async () => {
    events.subscribe(TRANSACTION_RECORDED, () => {
      throw new Error("listener broke");
    });
    const later: string[] = [];
    events.subscribe(TRANSACTION_RECORDED, (e: TransactionRecordedV1) => void later.push(e.eventId));
    await service().record(DEV_USER_ID, "k1", input());
    expect(later).toHaveLength(1);
  });

  it("does not fail the request or the process when an async listener rejects", async () => {
    events.subscribe(TRANSACTION_RECORDED, async () => {
      throw new Error("async listener broke");
    });
    const created = await service().record(DEV_USER_ID, "k1", input());
    expect(created.id).toBeTruthy();
    await vi.waitFor(() => expect(logged.lines.some((l) => l.msg === "an event listener failed")).toBe(true));
  });
});
