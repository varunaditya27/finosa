import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPrismaClient } from "../../infrastructure/database/client.ts";
import { DEV_USER_ID, seedDatabase } from "../../infrastructure/database/seed.ts";
import { PermanentFailure, type OutboxEvent } from "../../infrastructure/messaging/outbox.worker.ts";
import { IMPORT_COMPLETED } from "../imports/imports.events.ts";
import { TRANSACTION_RECORDED } from "../transactions/transactions.events.ts";
import { categorySuggestionHandlers } from "./suggestions.consumer.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || new URL(url).pathname !== "/finosa_test") {
  throw new Error("TEST_DATABASE_URL must point at the finosa_test database");
}

const db = createPrismaClient(url);
const handlers = categorySuggestionHandlers(db);
let accountId: string;

type Fields = {
  kind?: "income" | "expense";
  merchant?: string | null;
  description?: string | null;
  status?: "posted" | "voided";
  categoryId?: string | null;
  importBatchId?: string;
};

const addTx = (fields: Fields = {}) =>
  db.transaction.create({
    data: {
      userId: DEV_USER_ID,
      accountId,
      kind: fields.kind ?? "expense",
      amountMinor: 25000n,
      effectiveDate: new Date("2026-12-01"),
      status: fields.status ?? "posted",
      merchant: fields.merchant === undefined ? "SWIGGY BLR 4821" : fields.merchant,
      description: fields.description,
      categoryId: fields.categoryId,
      importBatchId: fields.importBatchId,
    },
  });

function event(eventType: string, payload: Record<string, unknown>, schemaVersion = 1): OutboxEvent {
  const id = crypto.randomUUID();
  return { id, eventType, payload: { eventId: id, eventType, schemaVersion, payload } };
}
const recorded = (tx: { id: string }, over: Record<string, unknown> = {}) =>
  event(TRANSACTION_RECORDED, { transactionId: tx.id, userId: DEV_USER_ID, accountId, ...over });
const handleRecorded = (e: OutboxEvent) => handlers[TRANSACTION_RECORDED]!(e);

const categoryId = async (name: string) =>
  (await db.category.findFirstOrThrow({ where: { userId: DEV_USER_ID, name } })).id;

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

describe("suggesting a category for a recorded transaction", () => {
  it("stores one pending suggestion with its confidence, reason and model", async () => {
    const tx = await addTx();
    await handleRecorded(recorded(tx));
    const rows = await db.categorySuggestion.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      userId: DEV_USER_ID,
      transactionId: tx.id,
      categoryId: await categoryId("Food and groceries"),
      confidence: 0.9,
      reason: 'merchant contains "swiggy"',
      model: "rules",
      modelVersion: "1",
      status: "pending",
      chosenCategoryId: null,
      resolvedAt: null,
    });
  });

  it("leaves the transaction itself alone: a suggestion is not a fact", async () => {
    const tx = await addTx();
    await handleRecorded(recorded(tx));
    expect((await db.transaction.findUniqueOrThrow({ where: { id: tx.id } })).categoryId).toBeNull();
    expect(await db.monthlyTotal.count()).toBe(0);
  });

  it("handles a repeated delivery of the same event once", async () => {
    const tx = await addTx();
    const e = recorded(tx);
    await handleRecorded(e);
    await handleRecorded(e);
    expect(await db.categorySuggestion.count()).toBe(1);
  });

  it("keeps one suggestion per transaction when a different event points at it again", async () => {
    const tx = await addTx();
    await handleRecorded(recorded(tx));
    await handleRecorded(recorded(tx));
    expect(await db.categorySuggestion.count()).toBe(1);
  });

  it("suggests an income category for income", async () => {
    const tx = await addTx({ kind: "income", merchant: "ACME PAYROLL" });
    await handleRecorded(recorded(tx));
    expect((await db.categorySuggestion.findFirstOrThrow()).categoryId).toBe(await categoryId("Salary"));
  });

  it.each<[string, () => Promise<{ id: string }>]>([
    ["has a category already", async () => addTx({ categoryId: await categoryId("Food and groceries") })],
    ["is voided", () => addTx({ status: "voided" })],
    ["matches no rule", () => addTx({ merchant: "RAMESH KUMAR" })],
    [
      "is a transfer leg",
      async () => {
        const other = await db.account.create({
          data: { userId: DEV_USER_ID, name: "Other", type: "bank", openingBalanceMinor: 0n, openingBalanceDate: new Date("2026-01-01") },
        });
        const transfer = await db.transfer.create({
          data: { userId: DEV_USER_ID, fromAccountId: accountId, toAccountId: other.id, amountMinor: 25000n, effectiveDate: new Date("2026-12-01"), idempotencyKey: "t1" },
        });
        return db.transaction.create({
          data: { userId: DEV_USER_ID, accountId, kind: "transfer_out", amountMinor: 25000n, effectiveDate: new Date("2026-12-01"), merchant: "SWIGGY", transferId: transfer.id },
        });
      },
    ],
  ])("makes no suggestion when the transaction %s", async (_name, make) => {
    await handleRecorded(recorded(await make()));
    expect(await db.categorySuggestion.count()).toBe(0);
  });

  it("makes no suggestion when the user has no category of that name", async () => {
    await db.category.delete({ where: { userId_kind_name: { userId: DEV_USER_ID, kind: "expense", name: "Food and groceries" } } });
    const tx = await addTx();
    await handleRecorded(recorded(tx));
    expect(await db.categorySuggestion.count()).toBe(0);
  });

  it("quarantines an event that is malformed or points at nothing", async () => {
    await expect(handleRecorded(event(TRANSACTION_RECORDED, { transactionId: "nope" }))).rejects.toBeInstanceOf(PermanentFailure);
    await expect(handleRecorded(recorded({ id: crypto.randomUUID() }))).rejects.toBeInstanceOf(PermanentFailure);
    await expect(handleRecorded({ id: crypto.randomUUID(), eventType: TRANSACTION_RECORDED, payload: { schemaVersion: 2 } })).rejects.toBeInstanceOf(PermanentFailure);
  });

  it("does not read another user's transaction", async () => {
    const other = await db.user.create({ data: {} });
    const tx = await addTx();
    await expect(handleRecorded(recorded(tx, { userId: other.id }))).rejects.toBeInstanceOf(PermanentFailure);
    expect(await db.categorySuggestion.count()).toBe(0);
  });
});

describe("suggesting for every row of a completed import", () => {
  const batch = () =>
    db.importBatch.create({
      data: { userId: DEV_USER_ID, accountId, fileChecksum: "x", rowCount: 0, importedCount: 0, skippedCount: 0, duplicateCount: 0, failedCount: 0, idempotencyKey: crypto.randomUUID() },
    });
  const completed = (b: { id: string }) => event(IMPORT_COMPLETED, { batchId: b.id, userId: DEV_USER_ID });

  it("suggests for the batch's uncategorised rows only", async () => {
    const b = await batch();
    const food = await addTx({ importBatchId: b.id });
    const ride = await addTx({ importBatchId: b.id, merchant: "UBER INDIA 7731" });
    await addTx({ importBatchId: b.id, merchant: "RAMESH KUMAR" });
    await addTx({ importBatchId: b.id, categoryId: await categoryId("Shopping") });
    await addTx();
    await handlers[IMPORT_COMPLETED]!(completed(b));
    const rows = await db.categorySuggestion.findMany({ orderBy: { createdAt: "asc" } });
    expect(rows.map((r) => r.transactionId).sort()).toEqual([food.id, ride.id].sort());
  });

  it("does the work once when the event repeats, and skips rows that already have a suggestion", async () => {
    const b = await batch();
    const tx = await addTx({ importBatchId: b.id });
    await handleRecorded(recorded(tx));
    const e = completed(b);
    await handlers[IMPORT_COMPLETED]!(e);
    await handlers[IMPORT_COMPLETED]!(e);
    expect(await db.categorySuggestion.count()).toBe(1);
  });

  it("quarantines a batch that is not the user's", async () => {
    await expect(handlers[IMPORT_COMPLETED]!(completed({ id: crypto.randomUUID() }))).rejects.toBeInstanceOf(PermanentFailure);
  });
});
