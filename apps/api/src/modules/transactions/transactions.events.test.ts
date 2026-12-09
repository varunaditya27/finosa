import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPrismaClient } from "../../infrastructure/database/client.ts";
import { DEV_USER_ID, seedDatabase } from "../../infrastructure/database/seed.ts";
import { createAccountRepository } from "../accounts/accounts.repository.ts";
import { createAccountService } from "../accounts/accounts.service.ts";
import { createTransactionRepository } from "./transactions.repository.ts";
import { createTransactionService } from "./transactions.service.ts";
import { CATEGORY_CHANGED, TRANSACTION_RECORDED, TRANSACTION_VOIDED } from "./transactions.events.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || new URL(url).pathname !== "/finosa_test") {
  throw new Error("TEST_DATABASE_URL must point at the finosa_test database");
}

const db = createPrismaClient(url);
let accountId: string;

const service = () =>
  createTransactionService({
    transactions: createTransactionRepository(db),
    accounts: createAccountService(createAccountRepository(db)),
  });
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
  await db.$executeRaw`TRUNCATE users, outbox_events CASCADE`;
  await seedDatabase(db);
  accountId = (
    await db.account.create({
      data: { userId: DEV_USER_ID, name: "Main", type: "bank", openingBalanceMinor: 0n, openingBalanceDate: new Date("2026-01-01") },
    })
  ).id;
});

describe("recording a transaction writes an outbox row", () => {
  it("saves one pending row beside the transaction, carrying ids only", async () => {
    const created = await service().record(DEV_USER_ID, "k1", input());
    const rows = await db.outboxEvent.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      eventType: TRANSACTION_RECORDED,
      aggregateId: created.id,
      status: "pending",
      attempts: 0,
    });
    expect(rows[0]!.payload).toMatchObject({
      eventId: rows[0]!.id,
      eventType: TRANSACTION_RECORDED,
      schemaVersion: 1,
      aggregateId: created.id,
      payload: { transactionId: created.id, userId: DEV_USER_ID, accountId },
    });
    expect(Object.keys((rows[0]!.payload as { payload: object }).payload).sort()).toEqual([
      "accountId",
      "transactionId",
      "userId",
    ]);
  });

  it("writes no second row when the same request is replayed", async () => {
    await service().record(DEV_USER_ID, "k1", input());
    await service().record(DEV_USER_ID, "k1", input());
    expect(await db.outboxEvent.count()).toBe(1);
  });

  it("writes no row when validation fails", async () => {
    await expect(
      service().record(DEV_USER_ID, "k1", input({ accountId: "00000000-0000-7000-8000-0000000000ff" })),
    ).rejects.toThrow();
    expect(await db.outboxEvent.count()).toBe(0);
  });

  it("writes one row when several requests with the same key race", async () => {
    const results = await Promise.all(Array.from({ length: 6 }, () => service().record(DEV_USER_ID, "k1", input())));
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    expect(await db.transaction.count()).toBe(1);
    expect(await db.outboxEvent.count()).toBe(1);
  });

  it("saves neither the transaction nor an event when the outbox insert fails", async () => {
    await db.$executeRawUnsafe(`
      CREATE FUNCTION fail_outbox() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'outbox down'; END $$;
      CREATE TRIGGER fail_outbox BEFORE INSERT ON outbox_events FOR EACH ROW EXECUTE FUNCTION fail_outbox();
    `);
    try {
      await expect(service().record(DEV_USER_ID, "k1", input())).rejects.toThrow();
    } finally {
      await db.$executeRawUnsafe("DROP TRIGGER fail_outbox ON outbox_events; DROP FUNCTION fail_outbox();");
    }
    expect(await db.transaction.count()).toBe(0);
    expect(await db.outboxEvent.count()).toBe(0);
  });
});

describe("correcting a transaction writes outbox rows", () => {
  let otherAccountId: string;
  beforeEach(async () => {
    otherAccountId = (
      await db.account.create({
        data: { userId: DEV_USER_ID, name: "Other", type: "bank", openingBalanceMinor: 0n, openingBalanceDate: new Date("2026-01-01") },
      })
    ).id;
  });
  const events = () => db.outboxEvent.findMany({ orderBy: { id: "asc" } });
  const payloadOf = (row: { payload: unknown }) => (row.payload as { payload: { transactionId: string; accountId: string; userId: string } }).payload;

  it("saves a voided event for the original and a recorded event for the replacement, with each one's own account", async () => {
    const original = await service().record(DEV_USER_ID, "k1", input());
    await db.outboxEvent.deleteMany();
    const replacement = await service().correct(DEV_USER_ID, "c1", original.id, { accountId: otherAccountId, amountMinor: 30000n });
    const rows = await events();
    expect(rows.map((r) => r.eventType).sort()).toEqual([TRANSACTION_RECORDED, TRANSACTION_VOIDED]);
    const voided = rows.find((r) => r.eventType === TRANSACTION_VOIDED)!;
    const recorded = rows.find((r) => r.eventType === TRANSACTION_RECORDED)!;
    expect(voided).toMatchObject({ aggregateId: original.id, status: "pending" });
    expect(payloadOf(voided)).toEqual({ transactionId: original.id, userId: DEV_USER_ID, accountId });
    expect(recorded).toMatchObject({ aggregateId: replacement.id, status: "pending" });
    expect(payloadOf(recorded)).toEqual({ transactionId: replacement.id, userId: DEV_USER_ID, accountId: otherAccountId });
    expect(rows.every((r) => (r.payload as { eventId: string }).eventId === r.id)).toBe(true);
  });

  it("writes nothing more when the same correction is replayed", async () => {
    const original = await service().record(DEV_USER_ID, "k1", input());
    await service().correct(DEV_USER_ID, "c1", original.id, { amountMinor: 30000n });
    await service().correct(DEV_USER_ID, "c1", original.id, { amountMinor: 30000n });
    expect(await events()).toHaveLength(3);
  });

  it("writes nothing for a correction that is refused", async () => {
    const original = await service().record(DEV_USER_ID, "k1", input());
    await expect(service().correct(DEV_USER_ID, "c1", original.id, {})).rejects.toThrow();
    await expect(service().correct(DEV_USER_ID, "c2", crypto.randomUUID(), { amountMinor: 1n })).rejects.toThrow();
    expect(await events()).toHaveLength(1);
  });

  it("writes one pair when several corrections of the same transaction race", async () => {
    const original = await service().record(DEV_USER_ID, "k1", input());
    await Promise.allSettled(Array.from({ length: 5 }, (_, i) => service().correct(DEV_USER_ID, `c${i}`, original.id, { amountMinor: BigInt(30000 + i) })));
    expect(await db.transaction.count({ where: { status: "voided" } })).toBe(1);
    expect(await events()).toHaveLength(3);
  });

  it("leaves the original posted and writes no event when the outbox insert fails", async () => {
    const original = await service().record(DEV_USER_ID, "k1", input());
    await db.outboxEvent.deleteMany();
    await db.$executeRawUnsafe(`
      CREATE FUNCTION fail_outbox() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'outbox down'; END $$;
      CREATE TRIGGER fail_outbox BEFORE INSERT ON outbox_events FOR EACH ROW EXECUTE FUNCTION fail_outbox();
    `);
    try {
      await expect(service().correct(DEV_USER_ID, "c1", original.id, { amountMinor: 30000n })).rejects.toThrow();
    } finally {
      await db.$executeRawUnsafe("DROP TRIGGER fail_outbox ON outbox_events; DROP FUNCTION fail_outbox();");
    }
    expect(await db.transaction.findUniqueOrThrow({ where: { id: original.id } })).toMatchObject({ status: "posted" });
    expect(await db.transaction.count()).toBe(1);
    expect(await events()).toHaveLength(0);
  });
});

describe("changing a category writes an outbox row", () => {
  let foodId: string;
  beforeEach(async () => {
    foodId = (await db.category.findFirstOrThrow({ where: { userId: DEV_USER_ID, name: "Food and groceries" } })).id;
  });

  it("saves one category.changed event for a posted transaction", async () => {
    const tx = await service().record(DEV_USER_ID, "k1", input());
    await db.outboxEvent.deleteMany();
    await service().setCategory(DEV_USER_ID, tx.id, foodId);
    const rows = await db.outboxEvent.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ eventType: CATEGORY_CHANGED, aggregateId: tx.id, status: "pending" });
    expect((rows[0]!.payload as { payload: object }).payload).toEqual({ transactionId: tx.id, userId: DEV_USER_ID, accountId });
  });

  it("writes nothing when the change is refused", async () => {
    const tx = await service().record(DEV_USER_ID, "k1", input());
    await db.outboxEvent.deleteMany();
    await expect(service().setCategory(DEV_USER_ID, crypto.randomUUID(), foodId)).rejects.toThrow();
    await expect(service().setCategory(DEV_USER_ID, tx.id, crypto.randomUUID())).rejects.toThrow();
    await db.transaction.update({ where: { id: tx.id }, data: { status: "voided" } });
    await expect(service().setCategory(DEV_USER_ID, tx.id, foodId)).rejects.toThrow();
    expect(await db.outboxEvent.count()).toBe(0);
  });
});
