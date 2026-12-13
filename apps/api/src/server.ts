import { createServer } from "node:http";
import { pino } from "pino";
import { createApp } from "./app.ts";
import { loadConfig } from "./infrastructure/config/config.ts";
import { createPrismaClient } from "./infrastructure/database/client.ts";
import { closeServer } from "./infrastructure/http/shutdown.ts";

const SHUTDOWN_DEADLINE_MS = 10_000;

const config = loadConfig(process.env);
const logger = pino({ level: config.LOG_LEVEL });
const db = createPrismaClient(config.DATABASE_URL);
const server = createServer(createApp({ logger, db, trustedProxyHops: config.TRUSTED_PROXY_HOPS, allowedOrigins: config.ALLOWED_ORIGINS }));

server.listen(config.PORT, () => {
  logger.info({ port: config.PORT }, "listening");
});

let stopping = false;
function stop(signal: string): void {
  if (stopping) {
    logger.warn({ signal }, "second signal, exiting now");
    process.exit(1);
  }
  stopping = true;
  logger.info({ signal }, "shutting down");
  void closeServer(server, SHUTDOWN_DEADLINE_MS).then(async (outcome) => {
    logger.info({ outcome }, "server closed");
    await db.$disconnect();
    process.exitCode = outcome === "clean" ? 0 : 1;
  });
}
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));
