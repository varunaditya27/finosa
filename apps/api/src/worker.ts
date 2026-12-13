import { pino } from "pino";
import { loadConfig } from "./infrastructure/config/config.ts";
import { createPrismaClient } from "./infrastructure/database/client.ts";
import { combineHandlers } from "./infrastructure/messaging/combine-handlers.ts";
import { createOutboxListener } from "./infrastructure/messaging/outbox.listener.ts";
import { createOutboxRepository } from "./infrastructure/messaging/outbox.repository.ts";
import { createOutboxWorker } from "./infrastructure/messaging/outbox.worker.ts";
import { monthlyTotalsHandlers } from "./modules/summaries/monthly-totals.projector.ts";
import { recurringDetectionHandlers } from "./modules/recurring/recurring.consumer.ts";
import { categorySuggestionHandlers } from "./modules/suggestions/suggestions.consumer.ts";

const SHUTDOWN_DEADLINE_MS = 10_000;
const ML_TIMEOUT_MS = 5_000;

const config = loadConfig(process.env);
const logger = pino({ level: config.LOG_LEVEL });
const db = createPrismaClient(config.DATABASE_URL);
// The listener only wakes the loop sooner. The 1 second poll stays, because it also picks up retries that become due.
const listener = createOutboxListener({ connectionString: config.DATABASE_URL, logger });
// The config refuses to load with a service address and no secret, so testing both here only satisfies the types.
const mlHandlers = config.ML_SERVICE_URL && config.ML_SHARED_SECRET
  ? [recurringDetectionHandlers(db, { url: config.ML_SERVICE_URL, secret: config.ML_SHARED_SECRET, timeoutMs: ML_TIMEOUT_MS })]
  : [];
if (mlHandlers.length === 0) logger.warn("ML_SERVICE_URL is not set, so repeating payments are not looked for");
const worker = createOutboxWorker({
  outbox: createOutboxRepository(db),
  logger,
  handlers: combineHandlers(monthlyTotalsHandlers(db), categorySuggestionHandlers(db), ...mlHandlers),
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
  // A handler cut off here is safe: its lease runs out and the event is claimed again.
  setTimeout(() => process.exit(1), SHUTDOWN_DEADLINE_MS).unref();
}
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));

logger.info("worker started");
listener.start();
await worker.run(stopping.signal);
await listener.stop();
await db.$disconnect();
logger.info("worker stopped");
