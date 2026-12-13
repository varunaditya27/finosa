import { pino } from "pino";
import { loadConfig } from "./infrastructure/config/config.ts";
import { createPrismaClient } from "./infrastructure/database/client.ts";
import { runKafkaConsumer } from "./infrastructure/messaging/kafka.consumer.ts";
import { createRelayProducer } from "./infrastructure/messaging/kafka.relay.ts";
import type { OutboxHandler } from "./infrastructure/messaging/outbox.worker.ts";
import { monthlyTotalsHandlers, MONTHLY_TOTALS_CONSUMER } from "./modules/summaries/monthly-totals.projector.ts";
import { recurringDetectionHandlers, RECURRING_DETECTION_CONSUMER } from "./modules/recurring/recurring.consumer.ts";
import { categorySuggestionHandlers, CATEGORY_SUGGESTIONS_CONSUMER } from "./modules/suggestions/suggestions.consumer.ts";

const ML_TIMEOUT_MS = 5_000;
const SHUTDOWN_DEADLINE_MS = 10_000;

const config = loadConfig(process.env);
const logger = pino({ level: config.LOG_LEVEL });
if (!config.KAFKA_BROKERS) {
  logger.fatal("KAFKA_BROKERS is not set");
  process.exit(1);
}

const db = createPrismaClient(config.DATABASE_URL);
// The producer only writes retries and dead letters. The events themselves come from the relay.
const producer = await createRelayProducer(config.KAFKA_BROKERS);

const consumers: { name: string; handlers: Record<string, OutboxHandler> }[] = [
  { name: MONTHLY_TOTALS_CONSUMER, handlers: monthlyTotalsHandlers(db) },
  { name: CATEGORY_SUGGESTIONS_CONSUMER, handlers: categorySuggestionHandlers(db) },
];
// The config refuses to load with a service address and no secret, so testing both here only satisfies the types.
if (config.ML_SERVICE_URL && config.ML_SHARED_SECRET) {
  consumers.push({
    name: RECURRING_DETECTION_CONSUMER,
    handlers: recurringDetectionHandlers(db, { url: config.ML_SERVICE_URL, secret: config.ML_SHARED_SECRET, timeoutMs: ML_TIMEOUT_MS }),
  });
} else {
  logger.warn("ML_SERVICE_URL is not set, so repeating payments are not looked for");
}

const running = await Promise.all(
  consumers.map((c) => runKafkaConsumer({ brokers: config.KAFKA_BROKERS!, name: c.name, handlers: c.handlers, producer, logger, topic: config.KAFKA_TOPIC })),
);

function stop(signal: string): void {
  logger.info({ signal }, "shutting down");
  // A message cut off here is safe: its offset was not saved, so Kafka delivers it again.
  setTimeout(() => process.exit(1), SHUTDOWN_DEADLINE_MS).unref();
  void Promise.all(running.map((r) => r.stop()))
    .then(() => producer.disconnect())
    .then(() => db.$disconnect())
    .then(() => logger.info("consumers stopped"));
}
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));
logger.info({ consumers: consumers.map((c) => c.name) }, "consumers started");
