import { pino } from "pino";
import { loadConfig } from "./infrastructure/config/config.ts";
import { createPrismaClient } from "./infrastructure/database/client.ts";
import { createRelayProducer, relayHandler } from "./infrastructure/messaging/kafka.relay.ts";
import { createOutboxListener } from "./infrastructure/messaging/outbox.listener.ts";
import { createOutboxRepository } from "./infrastructure/messaging/outbox.repository.ts";
import { createOutboxWorker } from "./infrastructure/messaging/outbox.worker.ts";

const TOPIC = "finosa.events";
const SHUTDOWN_DEADLINE_MS = 10_000;

const config = loadConfig(process.env);
const logger = pino({ level: config.LOG_LEVEL });
if (!config.KAFKA_BROKERS) {
  logger.fatal("KAFKA_BROKERS is not set");
  process.exit(1);
}

const db = createPrismaClient(config.DATABASE_URL);
const listener = createOutboxListener({ connectionString: config.DATABASE_URL, logger });
const producer = await createRelayProducer(config.KAFKA_BROKERS);
const publish = relayHandler(producer, TOPIC);
const outbox = createOutboxRepository(db);

// Run one relay at a time: events of one account stay in order only if one process publishes them (ADR 0006).
// It also must not run beside `npm run worker`, which would claim the same rows.
const relay = createOutboxWorker({
  outbox,
  logger,
  // A failed publish is never the event's fault, so it is retried without limit instead of being quarantined.
  config: { maxAttempts: Number.POSITIVE_INFINITY },
  // Every event type is published the same way, so any type name finds the same handler.
  handlers: new Proxy({}, { get: () => publish }),
  idleWait: listener.wait,
});

const stopping = new AbortController();
function stop(signal: string): void {
  if (stopping.signal.aborted) {
    logger.warn({ signal }, "second signal, exiting now");
    process.exit(1);
  }
  logger.info({ signal }, "shutting down, finishing the current batch");
  stopping.abort();
  // A publish cut off here is safe: the lease runs out and the event is claimed again.
  setTimeout(() => process.exit(1), SHUTDOWN_DEADLINE_MS).unref();
}
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));

logger.info({ topic: TOPIC }, "relay started");
listener.start();
await relay.run(stopping.signal);
await listener.stop();
await producer.disconnect();
await db.$disconnect();
logger.info("relay stopped");
