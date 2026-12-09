import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPrismaClient } from "../../infrastructure/database/client.ts";
import { DEV_USER_ID, seedDatabase } from "../../infrastructure/database/seed.ts";
import { PermanentFailure, type OutboxEvent } from "../../infrastructure/messaging/outbox.worker.ts";
import { createMonthlyTotalsProjector, MONTHLY_TOTALS_CONSUMER, monthlyTotalsHandlers } from "./monthly-totals.projector.ts";
import { IMPORT_COMPLETED } from "../imports/imports.events.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || new URL(url).pathname !== "/finosa_test") {
  throw new Error("TEST_DATABASE_URL must point at the finosa_test database");
}

const db = createPrismaClient(url);
const handle = createMonthlyTotalsProjector(db);
let accountId: string;
let otherAccountId: string;
let foodId: string;

type Fields = {
  kind?: "income" | "expense" | "transfer_in" | "transfer_out";
  amount?: bigint;
  date?: string;
  status?: "posted" | "voided";
  categoryId?: string | null;
  account?: string;
  transferId?: string;
};

async function addTx(fields: Fields = {}) {
  return db.transaction.create({
    data: {
      userId: DEV_USER_ID,
      accountId: fields.account ?? accountId,
      kind: fields.kind ?? "expense",
      amountMinor: fields.amount ?? 25000n,
      effectiveDate: new Date(fields.date ?? "2026-12-01"),
      status: fields.status ?? "posted",
      categoryId: fields.categoryId === undefined ? foodId : fields.categoryId,
      transferId: fields.transferId,
    },
  });
}

function recorded(tx: { id: string; accountId: string }, over: Record<string, unknown> = {}): OutboxEvent {
  const id = crypto.randomUUID();
  return {
    id,
    eventType: "transaction.recorded.v1",
    payload: {
      eventId: id,
      eventType: "transaction.recorded.v1",
      schemaVersion: 1,
      occurredAt: new Date().toISOString(),
      aggregateId: tx.id,
      payload: { transactionId: tx.id, userId: DEV_USER_ID, accountId: tx.accountId },
      ...over,
    },
  };
}

async function totals() {
  const rows = await db.monthlyTotal.findMany({ orderBy: [{ month: "asc" }, { kind: "asc" }, { totalMinor: "asc" }] });
  return rows.map((r) => ({
    account: r.accountId,
    month: r.month.toISOString().slice(0, 10),
    categoryId: r.categoryId,
    kind: r.kind,
    total: r.totalMinor,
    count: r.transactionCount,
  }));
}

beforeAll(() => db.$connect());
afterAll(() => db.$disconnect());
beforeEach(async () => {
  await db.$executeRaw`TRUNCATE users, outbox_events, processed_events CASCADE`;
  await seedDatabase(db);
  const make = async (name: string) =>
    (await db.account.create({ data: { userId: DEV_USER_ID, name, type: "bank", openingBalanceMinor: 0n, openingBalanceDate: new Date("2026-01-01") } })).id;
  accountId = await make("Main");
  otherAccountId = await make("Other");
  foodId = (await db.category.findFirstOrThrow({ where: { userId: DEV_USER_ID, name: "Food and groceries" } })).id;
});

describe("rebuilding a month from the ledger", () => {
  it("writes one row for a recorded expense", async () => {
    const tx = await addTx();
    await handle(recorded(tx));
    expect(await totals()).toEqual([{ account: accountId, month: "2026-12-01", categoryId: foodId, kind: "expense", total: 25000n, count: 1 }]);
  });

  it("sums transactions in the same account, month, category and kind", async () => {
    await addTx({ amount: 10000n });
    const tx = await addTx({ amount: 5000n });
    await handle(recorded(tx));
    expect(await totals()).toMatchObject([{ total: 15000n, count: 2 }]);
  });

  it("keeps income, expense, uncategorised and other categories apart, and leaves other months and accounts alone", async () => {
    await addTx({ kind: "income", amount: 90000n, categoryId: null });
    await addTx({ categoryId: null, amount: 700n });
    await addTx({ date: "2026-11-30" });
    await addTx({ account: otherAccountId });
    const tx = await addTx();
    await handle(recorded(tx));
    const rows = await totals();
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.month)).toEqual(["2026-12-01", "2026-12-01", "2026-12-01"]);
    expect(rows.find((r) => r.kind === "income")).toMatchObject({ total: 90000n, categoryId: null });
    expect(rows.find((r) => r.kind === "expense" && r.categoryId === null)).toMatchObject({ total: 700n });
    expect(rows.find((r) => r.categoryId === foodId)).toMatchObject({ total: 25000n, count: 1 });
    expect(rows.some((r) => r.account === otherAccountId)).toBe(false);
  });

  it("does not count voided transactions or transfer legs", async () => {
    await addTx({ status: "voided", amount: 99900n });
    const transfer = await db.transfer.create({
      data: { userId: DEV_USER_ID, fromAccountId: accountId, toAccountId: otherAccountId, amountMinor: 88800n, effectiveDate: new Date("2026-12-01"), idempotencyKey: "t1" },
    });
    await addTx({ kind: "transfer_out", categoryId: null, amount: 88800n, transferId: transfer.id });
    const tx = await addTx({ amount: 100n });
    await handle(recorded(tx));
    expect(await totals()).toMatchObject([{ total: 100n, count: 1 }]);
  });

  it("removes a row when nothing in that slot is posted any more", async () => {
    const tx = await addTx();
    await handle(recorded(tx));
    await db.transaction.update({ where: { id: tx.id }, data: { status: "voided" } });
    await handle(recorded(tx));
    expect(await totals()).toEqual([]);
  });
});

describe("repeats and ordering", () => {
  it("ends in the same state when one event is delivered five times as when it is delivered once", async () => {
    const tx = await addTx();
    const event = recorded(tx);
    await handle(event);
    const once = await totals();
    for (let i = 0; i < 4; i++) await handle(event);
    expect(await totals()).toEqual(once);
    expect(await db.processedEvent.findMany()).toMatchObject([{ consumerName: MONTHLY_TOTALS_CONSUMER, eventId: event.id }]);
  });

  it("ends in the same state whichever order the events arrive in", async () => {
    const first = await addTx({ amount: 1000n });
    const second = await addTx({ amount: 2000n });
    await handle(recorded(second));
    await handle(recorded(first));
    expect(await totals()).toMatchObject([{ total: 3000n, count: 2 }]);
  });

  it("stays correct when many events for one month are handled at the same time", async () => {
    const txs = await Promise.all(Array.from({ length: 8 }, (_, i) => addTx({ amount: BigInt((i + 1) * 100) })));
    await Promise.all(txs.map((tx) => handle(recorded(tx))));
    expect(await totals()).toMatchObject([{ total: 3600n, count: 8 }]);
  });
});

describe("events it must refuse", () => {
  it.each([
    ["has no payload", { payload: undefined }],
    ["has a transaction id that is not a UUID", { payload: { transactionId: "nope", userId: DEV_USER_ID, accountId: "x" } }],
    ["has the wrong schema version", { schemaVersion: 2 }],
  ])("quarantines an event that %s, and writes nothing", async (_name, over) => {
    const tx = await addTx();
    await expect(handle(recorded(tx, over))).rejects.toBeInstanceOf(PermanentFailure);
    expect(await totals()).toEqual([]);
    expect(await db.processedEvent.count()).toBe(0);
  });

  it("refuses an event for a transaction that does not exist", async () => {
    const ghost = { id: crypto.randomUUID(), accountId };
    await expect(handle(recorded(ghost))).rejects.toBeInstanceOf(PermanentFailure);
  });

  it("refuses an event naming a different user than the transaction's owner", async () => {
    const other = await db.user.create({ data: {} });
    const tx = await addTx();
    const event = recorded(tx, { payload: { transactionId: tx.id, userId: other.id, accountId } });
    await expect(handle(event)).rejects.toBeInstanceOf(PermanentFailure);
    expect(await totals()).toEqual([]);
  });
});

describe("failing half way", () => {
  it("does not remember the event as processed when the rebuild fails, so a retry does the work", async () => {
    const tx = await addTx();
    const event = recorded(tx);
    await db.$executeRawUnsafe(`
      CREATE FUNCTION fail_totals() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'totals down'; END $$;
      CREATE TRIGGER fail_totals BEFORE INSERT ON monthly_totals FOR EACH ROW EXECUTE FUNCTION fail_totals();
    `);
    try {
      await expect(handle(event)).rejects.toThrow();
    } finally {
      await db.$executeRawUnsafe("DROP TRIGGER fail_totals ON monthly_totals; DROP FUNCTION fail_totals();");
    }
    expect(await db.processedEvent.count()).toBe(0);
    await handle(event);
    expect(await totals()).toMatchObject([{ total: 25000n, count: 1 }]);
  });
});

describe("an import completing", () => {
  const importHandler = monthlyTotalsHandlers(db)[IMPORT_COMPLETED]!;

  async function importBatch(rows: { date: string; amount: bigint; account?: string }[], userId = DEV_USER_ID) {
    const batch = await db.importBatch.create({
      data: { userId, accountId, fileChecksum: "x", rowCount: rows.length, importedCount: rows.length, skippedCount: 0, duplicateCount: 0, failedCount: 0, idempotencyKey: crypto.randomUUID() },
    });
    for (const row of rows) {
      await db.transaction.create({
        data: { userId, accountId: row.account ?? accountId, kind: "expense", amountMinor: row.amount, effectiveDate: new Date(row.date), origin: "csv", importBatchId: batch.id },
      });
    }
    return batch;
  }
  const completed = (batch: { id: string }, over: Record<string, unknown> = {}): OutboxEvent => {
    const id = crypto.randomUUID();
    return {
      id,
      eventType: IMPORT_COMPLETED,
      payload: { eventId: id, schemaVersion: 1, payload: { batchId: batch.id, userId: DEV_USER_ID, accountId }, ...over },
    };
  };

  it("rebuilds every month the batch touched, and only those", async () => {
    await addTx({ date: "2026-10-05", amount: 111n });
    const batch = await importBatch([{ date: "2026-11-30", amount: 400n }, { date: "2026-12-02", amount: 500n }, { date: "2026-12-09", amount: 50n }, { date: "2026-12-15", amount: 5n, account: otherAccountId }]);
    await importHandler(completed(batch));
    expect((await totals()).map((r) => [r.account === accountId ? "main" : "other", r.month, r.total])).toEqual([
      ["main", "2026-11-01", 400n],
      ["other", "2026-12-01", 5n],
      ["main", "2026-12-01", 550n],
    ]);
  });

  it("ends in the same state when delivered five times as when delivered once", async () => {
    const batch = await importBatch([{ date: "2026-11-30", amount: 400n }, { date: "2026-12-02", amount: 500n }]);
    const event = completed(batch);
    await importHandler(event);
    const once = await totals();
    for (let i = 0; i < 4; i++) await importHandler(event);
    expect(await totals()).toEqual(once);
    expect(await db.processedEvent.count()).toBe(1);
  });

  it("stays correct and does not deadlock when overlapping batches are handled at the same time", async () => {
    const batches = await Promise.all(
      Array.from({ length: 6 }, (_, i) => importBatch([{ date: "2026-11-10", amount: BigInt(100 + i) }, { date: "2026-12-10", amount: BigInt(200 + i) }])),
    );
    await Promise.all(batches.map((b) => importHandler(completed(b))));
    expect((await totals()).map((r) => [r.month, r.total, r.count])).toEqual([
      ["2026-11-01", 615n, 6],
      ["2026-12-01", 1215n, 6],
    ]);
  });

  it.each([
    ["a batch that does not exist", () => completed({ id: crypto.randomUUID() })],
    ["a payload that is not valid", () => completed({ id: crypto.randomUUID() }, { payload: { batchId: "nope", userId: DEV_USER_ID } })],
  ])("quarantines %s, and writes nothing", async (_name, make) => {
    await expect(importHandler(make())).rejects.toBeInstanceOf(PermanentFailure);
    expect(await totals()).toEqual([]);
    expect(await db.processedEvent.count()).toBe(0);
  });

  it("refuses a batch that belongs to another user", async () => {
    const other = await db.user.create({ data: {} });
    const otherAccount = await db.account.create({ data: { userId: other.id, name: "Theirs", type: "bank", openingBalanceMinor: 0n, openingBalanceDate: new Date("2026-01-01") } });
    const batch = await db.importBatch.create({
      data: { userId: other.id, accountId: otherAccount.id, fileChecksum: "x", rowCount: 0, importedCount: 0, skippedCount: 0, duplicateCount: 0, failedCount: 0, idempotencyKey: "z" },
    });
    await expect(importHandler(completed(batch))).rejects.toBeInstanceOf(PermanentFailure);
  });
});
