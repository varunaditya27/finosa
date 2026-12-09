// Load check for the outbox claim query and worker. Run: npm run bench:outbox
// It truncates outbox_events, so it only runs against the finosa_test database (TEST_DATABASE_URL).
// Numbers depend on the machine and on the database being local, so compare runs on the same machine only.
import { pino } from "pino";
import { createPrismaClient } from "../../src/infrastructure/database/client.ts";
import { createOutboxListener } from "../../src/infrastructure/messaging/outbox.listener.ts";
import { createOutboxRepository } from "../../src/infrastructure/messaging/outbox.repository.ts";
import { createOutboxWorker, type OutboxConfig } from "../../src/infrastructure/messaging/outbox.worker.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || new URL(url).pathname !== "/finosa_test") {
  throw new Error("TEST_DATABASE_URL must point at the finosa_test database");
}

const db = createPrismaClient(url);
const outbox = createOutboxRepository(db);
const logger = pino({ level: "silent" });
const EVENT_TYPE = "transaction.recorded.v1";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const percentile = (values: number[], p: number) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))]!;
const reset = () => db.$executeRawUnsafe("TRUNCATE outbox_events");
const seed = (count: number, status: "pending" | "delivered" = "pending") =>
  db.$executeRawUnsafe(
    `INSERT INTO outbox_events (event_type, aggregate_id, payload, status)
     SELECT '${EVENT_TYPE}', gen_random_uuid(), '{}', '${status}'::outbox_status FROM generate_series(1, ${count})`,
  );
async function statusCounts(): Promise<Record<string, number>> {
  const rows = await db.$queryRawUnsafe<{ status: string; n: bigint }[]>("SELECT status, count(*) AS n FROM outbox_events GROUP BY status");
  return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
}

async function claimLatency(label: string): Promise<Record<string, string>> {
  const times: number[] = [];
  for (let i = 0; i < 300; i++) {
    const start = performance.now();
    await outbox.claim(10, 30);
    times.push(performance.now() - start);
  }
  return { scenario: label, "p50 ms": percentile(times, 0.5).toFixed(1), "p99 ms": percentile(times, 0.99).toFixed(1) };
}

interface DrainOptions {
  handlerMs?: number;
  failRate?: number;
  config?: Partial<OutboxConfig>;
}

async function drain(scenario: string, workers: number, events: number, { handlerMs = 0, failRate = 0, config }: DrainOptions = {}) {
  await reset();
  await seed(events);
  const handled = new Map<string, number>();
  const worker = createOutboxWorker({
    outbox,
    logger,
    config,
    handlers: {
      [EVENT_TYPE]: async (event) => {
        if (handlerMs) await sleep(handlerMs);
        if (Math.random() < failRate) throw new Error("injected");
        handled.set(event.id, (handled.get(event.id) ?? 0) + 1);
      },
    },
  });

  const start = performance.now();
  let stop = false;
  const loops = Array.from({ length: workers }, async () => {
    while (!stop) if ((await worker.runOnce()) === 0) await sleep(5);
  });
  for (;;) {
    const counts = await statusCounts();
    if (!counts.pending && !counts.processing) break;
    if (performance.now() - start > 120_000) throw new Error(`${scenario} did not finish: ${JSON.stringify(counts)}`);
    await sleep(50);
  }
  stop = true;
  await Promise.all(loops);

  const seconds = (performance.now() - start) / 1000;
  return {
    scenario,
    workers,
    events,
    seconds: seconds.toFixed(1),
    "events/s": (events / seconds).toFixed(0),
    final: JSON.stringify(await statusCounts()),
    "handled twice": [...handled.values()].filter((n) => n > 1).length,
  };
}

// A handler slower than its lease: a second worker takes the event while the first is still working.
async function slowerThanLease() {
  await reset();
  await seed(1);
  let handledCount = 0;
  const worker = createOutboxWorker({
    outbox,
    logger,
    config: { leaseSeconds: 1 },
    handlers: {
      [EVENT_TYPE]: async () => {
        await sleep(2500);
        handledCount++;
      },
    },
  });
  const first = worker.runOnce();
  await sleep(1300);
  await Promise.all([first, worker.runOnce()]);
  return { scenario: "handler 2.5 s, lease 1 s", "times one event was handled": handledCount };
}

// From the moment an event is saved to the moment a handler starts, with the default 1 second poll, with and without the listener.
async function endToEndDelay(withListener: boolean) {
  await reset();
  const savedAt = new Map<string, number>();
  const delays: number[] = [];
  const listener = withListener ? createOutboxListener({ connectionString: url!, logger }) : undefined;
  listener?.start();
  await listener?.ready();
  const worker = createOutboxWorker({
    outbox,
    logger,
    handlers: { [EVENT_TYPE]: async (event) => void delays.push(Date.now() - savedAt.get(event.id)!) },
    idleWait: listener?.wait,
  });
  const stop = new AbortController();
  const running = worker.run(stop.signal);
  for (let i = 0; i < 25; i++) {
    await sleep(100 + Math.random() * 800);
    const now = Date.now();
    const event = await db.outboxEvent.create({ data: { eventType: EVENT_TYPE, aggregateId: crypto.randomUUID(), payload: {} } });
    savedAt.set(event.id, now);
  }
  while (delays.length < 25) await sleep(50);
  stop.abort();
  await running;
  await listener?.stop();
  return { scenario: `delay with a 1 s poll${withListener ? " and the listener" : ""}, 25 events`, "p50 ms": percentile(delays, 0.5), "p95 ms": percentile(delays, 0.95), "max ms": Math.max(...delays) };
}

// A million old rows deleted while claims keep running: does pruning block the worker?
async function pruneAtVolume() {
  await reset();
  await db.$executeRawUnsafe("TRUNCATE processed_events");
  await db.$executeRawUnsafe(
    `INSERT INTO outbox_events (event_type, aggregate_id, payload, status, occurred_at)
     SELECT '${EVENT_TYPE}', gen_random_uuid(), '{}', 'delivered', now() - interval '10 days' FROM generate_series(1, 500000)`,
  );
  await db.$executeRawUnsafe(
    "INSERT INTO processed_events (consumer_name, event_id, processed_at) SELECT 'bench', gen_random_uuid(), now() - interval '10 days' FROM generate_series(1, 500000)",
  );
  await seed(1000);
  await db.$executeRawUnsafe("ANALYZE outbox_events; ANALYZE processed_events");

  const backlogStart = performance.now();
  await outbox.backlog();
  const backlogMs = performance.now() - backlogStart;

  const claimTimes: number[] = [];
  let pruning = true;
  const claimer = (async () => {
    while (pruning) {
      const start = performance.now();
      await outbox.claim(10, 30);
      claimTimes.push(performance.now() - start);
      await sleep(5);
    }
  })();
  const pruneStart = performance.now();
  const removed = await outbox.prune(7);
  const pruneSeconds = (performance.now() - pruneStart) / 1000;
  pruning = false;
  await claimer;
  return {
    scenario: "prune 500k + 500k old rows",
    "removed (outbox/inbox)": `${removed.outbox}/${removed.inbox}`,
    "prune s": pruneSeconds.toFixed(1),
    "backlog() ms before": backlogMs.toFixed(1),
    "claims during prune": claimTimes.length,
    "claim p99 ms during": percentile(claimTimes, 0.99).toFixed(1),
  };
}

try {
  await reset();
  const latency = [await claimLatency("empty claim, empty table")];
  await seed(200_000, "delivered");
  await db.$executeRawUnsafe("ANALYZE outbox_events");
  latency.push(await claimLatency("empty claim, 200,000 delivered rows"));
  console.table(latency);

  console.table([
    await drain("no-op handler", 1, 5000),
    await drain("no-op handler", 2, 5000),
    await drain("no-op handler", 4, 5000),
    await drain("25 ms handler", 1, 400, { handlerMs: 25 }),
    await drain("25 ms handler", 4, 400, { handlerMs: 25 }),
    await drain("10% failures, short waits", 2, 1000, { failRate: 0.1, config: { baseDelayMs: 20, maxDelayMs: 200 } }),
  ]);
  console.table([
    await drain("slow handlers, batch 10, lease 1 s", 2, 40, { handlerMs: 300, config: { leaseSeconds: 1, batchSize: 10 } }),
  ]);
  console.table([await slowerThanLease()]);
  console.table([await endToEndDelay(false), await endToEndDelay(true)]);
  console.table([await pruneAtVolume()]);
} finally {
  await reset();
  await db.$disconnect();
}
