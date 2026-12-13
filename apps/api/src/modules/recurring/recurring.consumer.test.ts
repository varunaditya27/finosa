import type { IncomingMessage, ServerResponse } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPrismaClient } from "../../infrastructure/database/client.ts";
import { DEV_USER_ID, seedDatabase } from "../../infrastructure/database/seed.ts";
import { PermanentFailure, type OutboxEvent } from "../../infrastructure/messaging/outbox.worker.ts";
import { startServer } from "../../testing/start-server.ts";
import { IMPORT_COMPLETED } from "../imports/imports.events.ts";
import { CATEGORY_CHANGED, TRANSACTION_RECORDED, TRANSACTION_VOIDED } from "../transactions/transactions.events.ts";
import { recurringDetectionHandlers } from "./recurring.consumer.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || new URL(url).pathname !== "/finosa_test") {
  throw new Error("TEST_DATABASE_URL must point at the finosa_test database");
}

const db = createPrismaClient(url);
const SECRET = "test-secret-that-is-at-least-32-characters-long";

type Payment = { date: string; amountMinor: string };
type Reply = { status: number; body: unknown; delayMs?: number };
let calls: { path: string; authorization: string | undefined; payments: Payment[] }[];
let reply: (payments: Payment[]) => Reply;
let ml: Awaited<ReturnType<typeof startServer>>;

const candidateFor = (payments: Payment[]) => ({
  frequency: "monthly",
  typicalAmountMinor: "64900",
  lastDate: payments.map((p) => p.date).sort().at(-1),
  nextExpectedDate: "2026-12-14",
  occurrences: payments.length,
  confidence: 0.6,
  reason: "a pattern",
  model: "rules",
  modelVersion: "1",
});
const found = (payments: Payment[]): Reply => ({ status: 200, body: { candidate: candidateFor(payments) } });

async function fakeService(req: IncomingMessage, res: ServerResponse) {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const payments = (JSON.parse(Buffer.concat(chunks).toString()) as { payments: Payment[] }).payments;
  calls.push({ path: req.url ?? "", authorization: req.headers.authorization, payments });
  if (req.headers.authorization !== `Bearer ${SECRET}`) {
    res.writeHead(401, { "content-type": "application/json" }).end("{}");
    return;
  }
  const { status, body, delayMs } = reply(payments);
  if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

let accountId: string;
let handlers: ReturnType<typeof recurringDetectionHandlers>;

beforeAll(async () => {
  await db.$connect();
  ml = await startServer(fakeService);
  handlers = recurringDetectionHandlers(db, { url: ml.baseUrl, secret: SECRET, timeoutMs: 300 });
});
afterAll(async () => {
  await ml.close();
  await db.$disconnect();
});
beforeEach(async () => {
  calls = [];
  reply = found;
  await db.$executeRaw`TRUNCATE users, outbox_events, processed_events CASCADE`;
  await seedDatabase(db);
  accountId = (
    await db.account.create({
      data: { userId: DEV_USER_ID, name: "Main", type: "bank", openingBalanceMinor: 0n, openingBalanceDate: new Date("2020-01-01") },
    })
  ).id;
});

type Fields = { description?: string | null; date: string; amount?: bigint; kind?: "income" | "expense"; status?: "posted" | "voided"; userId?: string; importBatchId?: string };
async function pay(f: Fields) {
  const userId = f.userId ?? DEV_USER_ID;
  const account = userId === DEV_USER_ID ? accountId : (await db.account.findFirstOrThrow({ where: { userId } })).id;
  return db.transaction.create({
    data: {
      userId,
      accountId: account,
      kind: f.kind ?? "expense",
      amountMinor: f.amount ?? 64900n,
      effectiveDate: new Date(f.date),
      description: f.description === undefined ? "NETFLIX COM 4421 MUMBAI" : f.description,
      status: f.status ?? "posted",
      importBatchId: f.importBatchId,
    },
  });
}
const netflix = async () => {
  await pay({ date: "2026-09-14" });
  await pay({ date: "2026-10-14" });
  return pay({ date: "2026-11-14", description: "NETFLIX.COM 9930 DELHI" });
};

function event(eventType: string, payload: Record<string, unknown>, schemaVersion = 1): OutboxEvent {
  const id = crypto.randomUUID();
  return { id, eventType, payload: { eventId: id, eventType, schemaVersion, payload } };
}
const recorded = (tx: { id: string }, over: Record<string, unknown> = {}) =>
  event(TRANSACTION_RECORDED, { transactionId: tx.id, userId: DEV_USER_ID, accountId, ...over });
const handleRecorded = (e: OutboxEvent) => handlers[TRANSACTION_RECORDED]!(e);
const candidates = () => db.recurringCandidate.findMany();

describe("detecting a repeating payment when a transaction is recorded", () => {
  it("sends the payee's payments to the service and stores the answer as a pending candidate", async () => {
    const tx = await netflix();
    await handleRecorded(recorded(tx));

    expect(calls).toHaveLength(1);
    expect(calls[0]!.path).toBe("/recurring/detect");
    expect(calls[0]!.authorization).toBe(`Bearer ${SECRET}`);
    expect(calls[0]!.payments.sort((a, b) => a.date.localeCompare(b.date))).toEqual([
      { date: "2026-09-14", amountMinor: "64900" },
      { date: "2026-10-14", amountMinor: "64900" },
      { date: "2026-11-14", amountMinor: "64900" },
    ]);
    expect(await candidates()).toMatchObject([
      {
        userId: DEV_USER_ID,
        kind: "expense",
        payeeKey: "netflix com",
        label: "NETFLIX.COM 9930 DELHI",
        frequency: "monthly",
        typicalAmountMinor: 64900n,
        occurrences: 3,
        confidence: 0.6,
        reason: "a pattern",
        model: "rules",
        modelVersion: "1",
        status: "pending",
        resolvedAt: null,
      },
    ]);
  });

  it("does not ask when the payee has fewer than three payments", async () => {
    await pay({ date: "2026-10-14" });
    const tx = await pay({ date: "2026-11-14" });
    await handleRecorded(recorded(tx));
    expect(calls).toHaveLength(0);
    expect(await candidates()).toEqual([]);
  });

  it("sends only this user's posted payments of the same kind to the same payee, within a year of the newest", async () => {
    const tx = await netflix();
    await pay({ date: "2026-08-14", status: "voided" });
    await pay({ date: "2026-08-14", description: "SPOTIFY 77" });
    await pay({ date: "2026-08-14", kind: "income" });
    await pay({ date: "2025-11-14" });
    await pay({ date: "2025-10-01" });
    const other = await db.user.create({ data: {} });
    await db.account.create({ data: { userId: other.id, name: "Theirs", type: "bank", openingBalanceMinor: 0n, openingBalanceDate: new Date("2020-01-01") } });
    await pay({ date: "2026-08-14", userId: other.id });
    await handleRecorded(recorded(tx));
    expect(calls[0]!.payments.map((p) => p.date).sort()).toEqual(["2026-09-14", "2026-10-14", "2026-11-14"]);
  });

  it("stores nothing when the service finds no pattern", async () => {
    reply = () => ({ status: 200, body: { candidate: null } });
    await handleRecorded(recorded(await netflix()));
    expect(await candidates()).toEqual([]);
  });

  it("asks nothing for a transaction with no usable payee text", async () => {
    await pay({ date: "2026-09-14", description: null });
    await pay({ date: "2026-10-14", description: null });
    const tx = await pay({ date: "2026-11-14", description: null });
    await handleRecorded(recorded(tx));
    expect(calls).toHaveLength(0);
  });

  it("does nothing more for an event it has already handled", async () => {
    const e = recorded(await netflix());
    await handleRecorded(e);
    await handleRecorded(e);
    expect(calls).toHaveLength(1);
    expect(await candidates()).toHaveLength(1);
  });
});

describe("a candidate that already exists", () => {
  const first = async () => {
    await handleRecorded(recorded(await netflix()));
    return (await candidates())[0]!;
  };
  const fourth = async () => {
    const tx = await pay({ date: "2026-12-14" });
    await handleRecorded(recorded(tx));
  };

  it("has its numbers refreshed while it is pending", async () => {
    await first();
    await fourth();
    expect(await candidates()).toMatchObject([{ occurrences: 4, status: "pending", resolvedAt: null }]);
  });

  it("has its numbers refreshed after the user confirmed it, and stays confirmed", async () => {
    const row = await first();
    const resolvedAt = new Date("2026-12-01T10:00:00Z");
    await db.recurringCandidate.update({ where: { id: row.id }, data: { status: "confirmed", resolvedAt } });
    await fourth();
    expect(await candidates()).toMatchObject([{ occurrences: 4, status: "confirmed", resolvedAt }]);
  });

  it("is left exactly as it was after the user dismissed it", async () => {
    const row = await first();
    await db.recurringCandidate.update({ where: { id: row.id }, data: { status: "dismissed", resolvedAt: new Date() } });
    const before = await db.recurringCandidate.findUniqueOrThrow({ where: { id: row.id } });
    await fourth();
    expect(await db.recurringCandidate.findUniqueOrThrow({ where: { id: row.id } })).toEqual(before);
  });
});

describe("when the service cannot answer", () => {
  it.each([
    ["is unreachable", async () => recurringDetectionHandlers(db, { url: "http://127.0.0.1:1", secret: SECRET, timeoutMs: 300 })],
    ["rejects the secret, which an operator can fix", async () => recurringDetectionHandlers(db, { url: ml.baseUrl, secret: "x".repeat(32), timeoutMs: 300 })],
    ["answers 503", async () => { reply = () => ({ status: 503, body: {} }); return handlers; }],
    ["is slower than the timeout", async () => { reply = (p) => ({ ...found(p), delayMs: 1000 }); return handlers; }],
  ])("throws an ordinary error, so the event is retried, when it %s", async (_name, setup) => {
    const tx = await netflix();
    const failing = await setup();
    const e = recorded(tx);
    const error = await failing[TRANSACTION_RECORDED]!(e).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(PermanentFailure);
    expect(await candidates()).toEqual([]);
    expect(await db.processedEvent.count()).toBe(0);
    reply = found;
    await handleRecorded(e);
    expect(await candidates()).toHaveLength(1);
  });

  it.each([
    ["rejects the request (422)", { status: 422, body: { detail: [] } }],
    ["answers something that is not the agreed shape", { status: 200, body: { candidate: { frequency: "daily" } } }],
    ["answers something that is not JSON", { status: 200, body: "oops" }],
  ])("quarantines the event when the service %s", async (_name, answer) => {
    reply = () => answer;
    await expect(handleRecorded(recorded(await netflix()))).rejects.toBeInstanceOf(PermanentFailure);
    expect(await candidates()).toEqual([]);
  });
});

describe("events it cannot use", () => {
  it("quarantines a malformed event, an unknown transaction and another user's transaction", async () => {
    await expect(handleRecorded(event(TRANSACTION_RECORDED, { transactionId: "nope" }))).rejects.toBeInstanceOf(PermanentFailure);
    await expect(handleRecorded(recorded({ id: crypto.randomUUID() }))).rejects.toBeInstanceOf(PermanentFailure);
    const other = await db.user.create({ data: {} });
    const tx = await netflix();
    await expect(handleRecorded(recorded(tx, { userId: other.id }))).rejects.toBeInstanceOf(PermanentFailure);
    expect(calls).toHaveLength(0);
  });

  it("listens to recorded transactions and completed imports only", () => {
    expect(Object.keys(handlers).sort()).toEqual([IMPORT_COMPLETED, TRANSACTION_RECORDED].sort());
    expect(handlers[TRANSACTION_VOIDED]).toBeUndefined();
    expect(handlers[CATEGORY_CHANGED]).toBeUndefined();
  });
});

describe("detecting after an import", () => {
  const batch = () =>
    db.importBatch.create({
      data: { userId: DEV_USER_ID, accountId, fileChecksum: "x", rowCount: 0, importedCount: 0, skippedCount: 0, duplicateCount: 0, failedCount: 0, idempotencyKey: crypto.randomUUID() },
    });
  const completed = (b: { id: string }) => event(IMPORT_COMPLETED, { batchId: b.id, userId: DEV_USER_ID });

  it("asks once for each payee in the batch that has enough history", async () => {
    const b = await batch();
    for (const date of ["2026-09-14", "2026-10-14", "2026-11-14"]) {
      await pay({ date, importBatchId: b.id });
      await pay({ date, description: "SPOTIFY 77", amount: 11900n, importBatchId: b.id });
    }
    await pay({ date: "2026-11-20", description: "RAMESH KUMAR", importBatchId: b.id });
    await handlers[IMPORT_COMPLETED]!(completed(b));
    expect(calls).toHaveLength(2);
    expect((await candidates()).map((c) => c.payeeKey).sort()).toEqual(["netflix com", "spotify"]);
  });

  it("quarantines a batch that is not the user's", async () => {
    await expect(handlers[IMPORT_COMPLETED]!(completed({ id: crypto.randomUUID() }))).rejects.toBeInstanceOf(PermanentFailure);
  });
});
