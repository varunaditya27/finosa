import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestLogger } from "../../testing/test-logger.ts";
import { createPrismaClient } from "../database/client.ts";
import { createOutboxListener } from "./outbox.listener.ts";
import { createOutboxRepository } from "./outbox.repository.ts";
import { createOutboxWorker } from "./outbox.worker.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || new URL(url).pathname !== "/finosa_test") {
  throw new Error("TEST_DATABASE_URL must point at the finosa_test database");
}

const APP = "finosa-test-listener";
const db = createPrismaClient(url);
const pool = new pg.Pool({ connectionString: url, max: 2 });
const outbox = createOutboxRepository(db);
const stops: (() => Promise<void> | void)[] = [];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const backends = async () =>
  (await pool.query<{ pid: number; state: string }>("SELECT pid, state FROM pg_stat_activity WHERE application_name = $1", [APP])).rows;
const newEvent = () => db.outboxEvent.create({ data: { eventType: "transaction.recorded.v1", aggregateId: crypto.randomUUID(), payload: {} } });
const row = (id: string) => db.outboxEvent.findUniqueOrThrow({ where: { id } });

function makeListener(connectionString = url!) {
  const logged = createTestLogger();
  const listener = createOutboxListener({ connectionString, logger: logged.logger, applicationName: APP, reconnectBaseMs: 30, reconnectMaxMs: 100 });
  stops.push(() => listener.stop());
  return { listener, logged };
}

beforeAll(() => db.$connect());
afterAll(async () => {
  await pool.end();
  await db.$disconnect();
});
beforeEach(() => db.$executeRaw`TRUNCATE outbox_events`);
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

describe("the wait", () => {
  it("returns at once when a signal came while nobody was waiting, then waits for the timeout again", async () => {
    const { listener } = makeListener();
    listener.start();
    await listener.ready();
    await listener.wait(50, new AbortController().signal); // the first wait after connecting returns at once, see below
    await newEvent();
    await sleep(200);
    const signal = new AbortController().signal;
    let start = Date.now();
    await listener.wait(5000, signal);
    expect(Date.now() - start).toBeLessThan(200);
    start = Date.now();
    await listener.wait(250, signal);
    expect(Date.now() - start).toBeGreaterThanOrEqual(200);
  });

  it("returns when told to stop", async () => {
    const { listener } = makeListener();
    const stop = new AbortController();
    const start = Date.now();
    const waiting = listener.wait(5000, stop.signal);
    stop.abort();
    await waiting;
    expect(Date.now() - start).toBeLessThan(500);
  });
});

describe("waking the worker", () => {
  it("delivers a new event within a fraction of a second although the poll interval is 10 seconds", async () => {
    const { listener } = makeListener();
    listener.start();
    await listener.ready();
    const worker = createOutboxWorker({
      outbox,
      logger: createTestLogger().logger,
      handlers: { "transaction.recorded.v1": async () => {} },
      config: { pollIntervalMs: 10_000 },
      idleWait: listener.wait,
    });
    const stop = new AbortController();
    const running = worker.run(stop.signal);
    stops.push(async () => {
      stop.abort();
      await running;
    });
    await sleep(300); // the loop is now idle, waiting
    const start = Date.now();
    const event = await newEvent();
    await vi.waitFor(async () => expect((await row(event.id)).status).toBe("delivered"), { timeout: 2000, interval: 10 });
    expect(Date.now() - start).toBeLessThan(1500);
  });

  it("still delivers by polling when the listener cannot connect", async () => {
    const { listener, logged } = makeListener("postgres://nobody:none@127.0.0.1:1/none");
    listener.start();
    const worker = createOutboxWorker({
      outbox,
      logger: createTestLogger().logger,
      handlers: { "transaction.recorded.v1": async () => {} },
      config: { pollIntervalMs: 50 },
      idleWait: listener.wait,
    });
    const stop = new AbortController();
    const running = worker.run(stop.signal);
    stops.push(async () => {
      stop.abort();
      await running;
    });
    const event = await newEvent();
    await vi.waitFor(async () => expect((await row(event.id)).status).toBe("delivered"), { timeout: 3000, interval: 20 });
    expect(logged.lines.some((l) => l.level === 40 || l.level === 50)).toBe(true);
  });
});

describe("the listener connection", () => {
  it("holds no transaction open, so it cannot block cleanup of the notification queue", async () => {
    const { listener } = makeListener();
    listener.start();
    await listener.ready();
    expect((await backends()).map((b) => b.state)).toEqual(["idle"]);
  });

  it("reconnects after its connection is killed, and hears signals again", async () => {
    const { listener } = makeListener();
    listener.start();
    await listener.ready();
    const [before] = await backends();
    await pool.query("SELECT pg_terminate_backend($1)", [before!.pid]);
    await vi.waitFor(async () => expect((await backends()).filter((b) => b.pid !== before!.pid)).toHaveLength(1), { timeout: 3000, interval: 20 });
    await listener.wait(50, new AbortController().signal); // clears the signal a reconnect sets on purpose
    await sleep(100);
    const start = Date.now();
    const waiting = listener.wait(5000, new AbortController().signal);
    await newEvent();
    await waiting;
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it("closes its connection when stopped", async () => {
    const { listener } = makeListener();
    listener.start();
    await listener.ready();
    expect(await backends()).toHaveLength(1);
    await listener.stop();
    await vi.waitFor(async () => expect(await backends()).toHaveLength(0), { timeout: 2000, interval: 20 });
  });
});
