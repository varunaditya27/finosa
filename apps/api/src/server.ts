import { createServer } from "node:http";
import { pino } from "pino";
import { createApp } from "./app.ts";
import { loadConfig } from "./infrastructure/config/config.ts";

const config = loadConfig(process.env);
const logger = pino({ level: config.LOG_LEVEL });
const server = createServer(createApp({ logger }));

server.listen(config.PORT, () => {
  logger.info({ port: config.PORT }, "listening");
});
