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
beforeEach(() => db.$executeRaw`TRUNCATE outbox_events, processed_events`);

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

const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000);

describe("pruning old rows", () => {
  it("deletes delivered events and inbox rows past the retention period, and nothing else", async () => {
    const oldDelivered = await db.outboxEvent.create({
      data: { eventType: "x", aggregateId: crypto.randomUUID(), payload: {}, status: "delivered", occurredAt: daysAgo(10) },
    });
    const keep = await Promise.all(
      (["delivered", "quarantined", "pending", "processing"] as const).map((status) =>
        db.outboxEvent.create({
          data: { eventType: "x", aggregateId: crypto.randomUUID(), payload: {}, status, occurredAt: status === "delivered" ? daysAgo(1) : daysAgo(30) },
        }),
      ),
    );
    await db.processedEvent.create({ data: { consumerName: "c", eventId: crypto.randomUUID(), processedAt: daysAgo(10) } });
    const recentInbox = await db.processedEvent.create({ data: { consumerName: "c", eventId: crypto.randomUUID(), processedAt: daysAgo(1) } });

    expect(await outbox.prune(7)).toEqual({ outbox: 1, inbox: 1 });

    expect((await db.outboxEvent.findMany()).map((r) => r.id).sort()).toEqual(keep.map((r) => r.id).sort());
    expect(await db.outboxEvent.findUnique({ where: { id: oldDelivered.id } })).toBeNull();
    expect((await db.processedEvent.findMany()).map((r) => r.eventId)).toEqual([recentInbox.eventId]);
  });
});

describe("the worker loop", () => {
  const loopConfig = { pollIntervalMs: 10 };
  const handlerFor = (fn: OutboxHandler) => ({ "transaction.recorded.v1": fn });
  const until = (check: () => Promise<boolean>) => vi.waitFor(async () => expect(await check()).toBe(true), { timeout: 3000, interval: 10 });

  it("delivers events as they appear and stops when told to", async () => {
    const worker = createOutboxWorker({ outbox, handlers: handlerFor(async () => {}), logger: createTestLogger().logger, config: loopConfig });
    const stop = new AbortController();
    const running = worker.run(stop.signal);
    const event = await addEvent();
    await until(async () => (await row(event.id)).status === "delivered");
    stop.abort();
    await running;
  });

  it("finishes the event it is working on before it stops", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let started = false;
    const worker = createOutboxWorker({
      outbox,
      logger: createTestLogger().logger,
      config: loopConfig,
      handlers: handlerFor(async () => {
        started = true;
        await gate;
      }),
    });
    const event = await addEvent();
    const stop = new AbortController();
    let finished = false;
    const running = worker.run(stop.signal).then(() => (finished = true));
    await until(async () => started);
    stop.abort();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(finished).toBe(false);
    release();
    await running;
    expect((await row(event.id)).status).toBe("delivered");
  });

  it("keeps going after the database fails, and logs it", async () => {
    let failures = 1;
    const flaky = {
      ...outbox,
      claim: async (limit: number, lease: number) => {
        if (failures-- > 0) throw new Error("database is down");
        return outbox.claim(limit, lease);
      },
    };
    const logged = createTestLogger();
    const worker = createOutboxWorker({ outbox: flaky, handlers: handlerFor(async () => {}), logger: logged.logger, config: loopConfig });
    const event = await addEvent();
    const stop = new AbortController();
    const running = worker.run(stop.signal);
    await until(async () => (await row(event.id)).status === "delivered");
    stop.abort();
    await running;
    expect(logged.lines.some((l) => l.level === 50)).toBe(true);
  });

  it("prunes old rows while it runs", async () => {
    const old = await db.outboxEvent.create({
      data: { eventType: "x", aggregateId: crypto.randomUUID(), payload: {}, status: "delivered", occurredAt: daysAgo(10) },
    });
    const worker = createOutboxWorker({ outbox, handlers: {}, logger: createTestLogger().logger, config: { ...loopConfig, retentionDays: 7, pruneIntervalMs: 0 } });
    const stop = new AbortController();
    const running = worker.run(stop.signal);
    await until(async () => (await db.outboxEvent.findUnique({ where: { id: old.id } })) === null);
    stop.abort();
    await running;
  });
});

describe("the backlog", () => {
  const add = (status: "pending" | "processing" | "delivered" | "quarantined", ageMinutes: number, attempts = 0) =>
    db.outboxEvent.create({
      data: { eventType: "x", aggregateId: crypto.randomUUID(), payload: {}, status, attempts, occurredAt: minutesAgo(ageMinutes) },
    });

  it("counts events by state and gives the age of the oldest one not yet delivered", async () => {
    await add("pending", 10);
    await add("pending", 3, 2);
    await add("processing", 5);
    await add("delivered", 60);
    await add("quarantined", 90);
    const backlog = await outbox.backlog();
    expect(backlog).toMatchObject({ pending: 2, retrying: 1, processing: 1, quarantined: 1 });
    expect(backlog.oldestUnfinishedSeconds).toBeGreaterThanOrEqual(600);
    expect(backlog.oldestUnfinishedSeconds).toBeLessThan(620);
  });

  it("has no age and no counts when everything is delivered", async () => {
    await add("delivered", 60);
    expect(await outbox.backlog()).toEqual({ pending: 0, retrying: 0, processing: 0, quarantined: 0, oldestUnfinishedSeconds: null, notificationQueueUsage: 0 });
  });

  it("is logged by the worker loop, as a warning when something is quarantined", async () => {
    await add("pending", 1);
    await add("quarantined", 1);
    const logged = createTestLogger();
    const worker = createOutboxWorker({ outbox, handlers: {}, logger: logged.logger, config: { pollIntervalMs: 10, backlogIntervalMs: 0 } });
    const stop = new AbortController();
    const running = worker.run(stop.signal);
    await vi.waitFor(() => expect(logged.lines.some((l) => l.msg === "outbox backlog")).toBe(true), { timeout: 3000 });
    stop.abort();
    await running;
    expect(logged.lines.find((l) => l.msg === "outbox backlog")).toMatchObject({ level: 40, quarantined: 1 });
  });
});

describe("the notification queue watch", () => {
  const empty = { pending: 0, retrying: 0, processing: 0, quarantined: 0, oldestUnfinishedSeconds: null };
  const runLoopWith = async (notificationQueueUsage: number) => {
    const logged = createTestLogger();
    const worker = createOutboxWorker({
      outbox: { ...outbox, backlog: async () => ({ ...empty, notificationQueueUsage }) },
      handlers: {},
      logger: logged.logger,
      config: { pollIntervalMs: 10, backlogIntervalMs: 0 },
    });
    const stop = new AbortController();
    const running = worker.run(stop.signal);
    await vi.waitFor(() => expect(logged.lines.some((l) => l.msg === "outbox backlog")).toBe(true), { timeout: 3000 });
    stop.abort();
    await running;
    return logged.lines.find((l) => l.msg === "outbox backlog")!;
  };

  it("is read from the database as a fraction between 0 and 1", async () => {
    const { notificationQueueUsage } = await outbox.backlog();
    expect(notificationQueueUsage).toBeGreaterThanOrEqual(0);
    expect(notificationQueueUsage).toBeLessThanOrEqual(1);
  });

  it("is logged as a warning once the queue is more than half full", async () => {
    expect(await runLoopWith(0.6)).toMatchObject({ level: 40, notificationQueueUsage: 0.6 });
  });

  it("is logged as plain information while the queue is mostly empty", async () => {
    expect(await runLoopWith(0.1)).toMatchObject({ level: 30, notificationQueueUsage: 0.1 });
  });
});

describe("a batch that outlives its lease", () => {
  it("hands back the events it has no time left for, without charging them an attempt", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) ids.push((await addEvent({ availableAt: minutesAgo(10 - i) })).id);
    const handled: string[] = [];
    const worker = createOutboxWorker({
      outbox,
      logger: createTestLogger().logger,
      config: { leaseSeconds: 1, batchSize: 4 },
      handlers: {
        "transaction.recorded.v1": async (event) => {
          await new Promise((resolve) => setTimeout(resolve, 500));
          handled.push(event.id);
        },
      },
    });

    await worker.runOnce();
    expect(handled).toEqual(ids.slice(0, 2));
    for (const id of ids.slice(2)) expect(await row(id)).toMatchObject({ status: "pending", attempts: 0, lockedUntil: null });

    await worker.runOnce();
    expect(handled).toEqual(ids);
  });
});

describe("requeueing quarantined events", () => {
  const add = (status: "pending" | "processing" | "delivered" | "quarantined", attempts = 5, errorCode: string | null = "TypeError") =>
    db.outboxEvent.create({
      data: { eventType: "transaction.recorded.v1", aggregateId: crypto.randomUUID(), payload: {}, status, attempts, lastErrorCode: errorCode, availableAt: minutesAhead(30) },
    });

  it("lists quarantined events with what is needed to decide", async () => {
    const quarantined = await add("quarantined", 5, "no_handler");
    await add("pending");
    await add("delivered");
    expect(await outbox.listQuarantined()).toEqual([
      { id: quarantined.id, eventType: "transaction.recorded.v1", attempts: 5, lastErrorCode: "no_handler", occurredAt: quarantined.occurredAt },
    ]);
  });

  it("puts the chosen quarantined events back as new, due now, and counts them", async () => {
    const a = await add("quarantined");
    const b = await add("quarantined");
    const untouched = await add("quarantined");
    expect(await outbox.requeue([a.id, b.id])).toBe(2);
    for (const event of [a, b]) {
      const stored = await row(event.id);
      expect(stored).toMatchObject({ status: "pending", attempts: 0, lockedUntil: null });
      expect(stored.availableAt.getTime()).toBeLessThanOrEqual(Date.now());
    }
    expect((await row(untouched.id)).status).toBe("quarantined");
  });

  it("puts every quarantined event back when asked for all", async () => {
    await add("quarantined");
    await add("quarantined");
    await add("pending");
    expect(await outbox.requeue()).toBe(2);
    expect(await outbox.listQuarantined()).toEqual([]);
  });

  it("never touches an event that is not quarantined, even when its id is given", async () => {
    const others = await Promise.all((["pending", "processing", "delivered"] as const).map((status) => add(status, 2)));
    expect(await outbox.requeue(others.map((e) => e.id))).toBe(0);
    for (const event of others) expect(await row(event.id)).toMatchObject({ status: event.status, attempts: 2 });
  });

  it("lets a worker deliver an event it quarantined earlier once a handler exists", async () => {
    const event = await addEvent({ eventType: "late.handler.v1" });
    const logger = createTestLogger().logger;
    await createOutboxWorker({ outbox, handlers: {}, logger }).runOnce();
    expect((await row(event.id)).status).toBe("quarantined");

    await outbox.requeue([event.id]);
    const handler = vi.fn(async () => {});
    await createOutboxWorker({ outbox, handlers: { "late.handler.v1": handler }, logger }).runOnce();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(await row(event.id)).toMatchObject({ status: "delivered", attempts: 1 });
  });
});
