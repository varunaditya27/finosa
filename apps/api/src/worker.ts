import { pino } from "pino";
import { loadConfig } from "./infrastructure/config/config.ts";
import { createPrismaClient } from "./infrastructure/database/client.ts";
import { createOutboxRepository } from "./infrastructure/messaging/outbox.repository.ts";
import { createOutboxWorker } from "./infrastructure/messaging/outbox.worker.ts";
import { TRANSACTION_RECORDED } from "./modules/transactions/transactions.events.ts";
import { createMonthlyTotalsProjector } from "./modules/summaries/monthly-totals.projector.ts";

const SHUTDOWN_DEADLINE_MS = 10_000;

const config = loadConfig(process.env);
const logger = pino({ level: config.LOG_LEVEL });
const db = createPrismaClient(config.DATABASE_URL);
const worker = createOutboxWorker({
  outbox: createOutboxRepository(db),
  logger,
  handlers: { [TRANSACTION_RECORDED]: createMonthlyTotalsProjector(db) },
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
await worker.run(stopping.signal);
await db.$disconnect();
logger.info("worker stopped");
