import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestLogger } from "../../testing/test-logger.ts";
import { createPrismaClient } from "../database/client.ts";
import { createOutboxRepository } from "./outbox.repository.ts";
import { createOutboxWorker, PermanentFailure, retryDelayMs, type OutboxHandler } from "./outbox.worker.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || new URL(url).pathname !== "/finosa_test") {
  throw new Error("TEST_DATABASE_URL must point at the finosa_test database");
}

const db = createPrismaClient(url);
const pool = new pg.Pool({ connectionString: url });
const outbox = createOutboxRepository(db);

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);
const minutesAhead = (m: number) => new Date(Date.now() + m * 60_000);

async function addEvent(fields: { eventType?: string; availableAt?: Date; status?: "pending" | "processing"; lockedUntil?: Date; attempts?: number } = {}) {
  return db.outboxEvent.create({
    data: {
      eventType: fields.eventType ?? "transaction.recorded.v1",
      aggregateId: crypto.randomUUID(),
      payload: { hello: "world" },
      availableAt: fields.availableAt ?? minutesAgo(1),
      status: fields.status ?? "pending",
      lockedUntil: fields.lockedUntil,
      attempts: fields.attempts ?? 0,
    },
  });
}
const row = (id: string) => db.outboxEvent.findUniqueOrThrow({ where: { id } });

beforeAll(() => db.$connect());
afterAll(async () => {
  await db.$disconnect();
  await pool.end();
});
beforeEach(() => db.$executeRaw`TRUNCATE outbox_events`);

describe("claiming events", () => {
  it("takes due pending rows, oldest first, up to the limit, and marks them processing", async () => {
    const oldest = await addEvent({ availableAt: minutesAgo(30) });
    const middle = await addEvent({ availableAt: minutesAgo(20) });
    await addEvent({ availableAt: minutesAgo(10) });
    const claimed = await outbox.claim(2, 30);
    expect(claimed.map((e) => e.id)).toEqual([oldest.id, middle.id]);
    expect(claimed[0]).toMatchObject({ eventType: "transaction.recorded.v1", payload: { hello: "world" }, attempts: 1 });
    const stored = await row(oldest.id);
    expect(stored.status).toBe("processing");
    expect(stored.lockedUntil!.getTime()).toBeGreaterThan(Date.now() + 20_000);
  });

  it("leaves rows alone that are not due yet", async () => {
    await addEvent({ availableAt: minutesAhead(5) });
    expect(await outbox.claim(10, 30)).toEqual([]);
  });

  it("leaves rows alone while another worker's lease is live, and takes them back once it expires", async () => {
    const held = await addEvent({ status: "processing", lockedUntil: minutesAhead(1), attempts: 1 });
    expect(await outbox.claim(10, 30)).toEqual([]);
    await db.outboxEvent.update({ where: { id: held.id }, data: { lockedUntil: minutesAgo(1) } });
    const claimed = await outbox.claim(10, 30);
    expect(claimed.map((e) => e.id)).toEqual([held.id]);
    expect(claimed[0]!.attempts).toBe(2);
  });

  it("never gives the same row to two claimers running at once", async () => {
    for (let i = 0; i < 20; i++) await addEvent();
    const results = await Promise.all(Array.from({ length: 4 }, () => outbox.claim(20, 30)));
    const ids = results.flat().map((e) => e.id);
    expect(ids).toHaveLength(20);
    expect(new Set(ids).size).toBe(20);
  });

  it("skips a row another transaction holds locked, instead of waiting for it", async () => {
    const locked = await addEvent({ availableAt: minutesAgo(30) });
    const free = await addEvent({ availableAt: minutesAgo(20) });
    const other = await pool.connect();
    try {
      await other.query("BEGIN");
      await other.query("SELECT id FROM outbox_events WHERE id = $1 FOR UPDATE", [locked.id]);
      const claimed = await outbox.claim(10, 30);
      expect(claimed.map((e) => e.id)).toEqual([free.id]);
    } finally {
      await other.query("ROLLBACK");
      other.release();
    }
  });
});

describe("retryDelayMs", () => {
  const config = { baseDelayMs: 1000, maxDelayMs: 60_000 };
  it("doubles with each attempt, with the random part between half and the full delay", () => {
    expect(retryDelayMs(1, config, () => 1)).toBe(1000);
    expect(retryDelayMs(1, config, () => 0)).toBe(500);
    expect(retryDelayMs(3, config, () => 1)).toBe(4000);
  });
  it("stops growing at the cap", () => {
    expect(retryDelayMs(30, config, () => 1)).toBe(60_000);
    expect(retryDelayMs(30, config, () => 0)).toBe(30_000);
  });
});

describe("the worker", () => {
  const config = { maxAttempts: 3 };
  function makeWorker(handlers: Record<string, OutboxHandler>) {
    const logged = createTestLogger();
    const worker = createOutboxWorker({ outbox, handlers, logger: logged.logger, config, random: () => 1 });
    return { worker, logged };
  }

  it("hands the payload to the handler and marks the row delivered", async () => {
    const event = await addEvent();
    const handler = vi.fn(async () => {});
    const { worker } = makeWorker({ "transaction.recorded.v1": handler });
    expect(await worker.runOnce()).toBe(1);
    expect(handler).toHaveBeenCalledWith({ id: event.id, eventType: "transaction.recorded.v1", payload: { hello: "world" } });
    expect(await row(event.id)).toMatchObject({ status: "delivered", lockedUntil: null });
  });

  it("does nothing when there is nothing due", async () => {
    const { worker } = makeWorker({});
    expect(await worker.runOnce()).toBe(0);
  });

  it("puts a failed event back with a later retry time, and does not rerun it straight away", async () => {
    const event = await addEvent();
    const handler = vi.fn(async () => {
      throw new TypeError("boom with private detail 12345");
    });
    const { worker, logged } = makeWorker({ "transaction.recorded.v1": handler });
    await worker.runOnce();
    const stored = await row(event.id);
    expect(stored).toMatchObject({ status: "pending", attempts: 1, lastErrorCode: "TypeError", lockedUntil: null });
    expect(stored.availableAt.getTime()).toBeGreaterThan(Date.now() + 500);
    expect(await worker.runOnce()).toBe(0);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(logged.lines)).not.toContain("12345");
  });

  it("quarantines an event after the last allowed attempt", async () => {
    const event = await addEvent();
    const { worker } = makeWorker({
      "transaction.recorded.v1": async () => {
        throw new Error("still broken");
      },
    });
    for (let i = 0; i < 3; i++) {
      await worker.runOnce();
      await db.outboxEvent.update({ where: { id: event.id }, data: { availableAt: minutesAgo(1) } });
    }
    expect(await row(event.id)).toMatchObject({ status: "quarantined", attempts: 3, lastErrorCode: "Error" });
    expect(await worker.runOnce()).toBe(0);
  });

  it("quarantines at once when the handler says the failure is permanent", async () => {
    const event = await addEvent();
    const handler = vi.fn(async () => {
      throw new PermanentFailure("malformed event with private detail 98765");
    });
    const { worker, logged } = makeWorker({ "transaction.recorded.v1": handler });
    await worker.runOnce();
    expect(await row(event.id)).toMatchObject({ status: "quarantined", attempts: 1, lastErrorCode: "PermanentFailure" });
    expect(JSON.stringify(logged.lines)).not.toContain("98765");
  });

  it("quarantines an event nobody handles, without retrying", async () => {
    const event = await addEvent({ eventType: "something.else.v1" });
    const { worker } = makeWorker({});
    await worker.runOnce();
    expect(await row(event.id)).toMatchObject({ status: "quarantined", lastErrorCode: "no_handler" });
  });

  it("quarantines an event whose attempts ran out because workers kept dying on it", async () => {
    const event = await addEvent({ status: "processing", lockedUntil: minutesAgo(1), attempts: 3 });
    const handler = vi.fn(async () => {});
    const { worker } = makeWorker({ "transaction.recorded.v1": handler });
    await worker.runOnce();
    expect(handler).not.toHaveBeenCalled();
    expect(await row(event.id)).toMatchObject({ status: "quarantined", lastErrorCode: "too_many_attempts" });
  });

  it("picks an event back up after its worker died mid-way", async () => {
    const event = await addEvent();
    await outbox.claim(10, 30);
    await db.outboxEvent.update({ where: { id: event.id }, data: { lockedUntil: minutesAgo(1) } });
    const handler = vi.fn(async () => {});
    const { worker } = makeWorker({ "transaction.recorded.v1": handler });
    await worker.runOnce();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(await row(event.id)).toMatchObject({ status: "delivered", attempts: 2 });
  });
});
