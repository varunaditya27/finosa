import type { RequestListener } from "node:http";
import type { Logger } from "pino";
import { withRequestHandling } from "./infrastructure/http/pipeline.ts";
import { createRouter } from "./infrastructure/http/router.ts";
import { healthRoutes } from "./modules/health/health.routes.ts";

export function createApp({ logger }: { logger: Logger }): RequestListener {
  return withRequestHandling(createRouter([...healthRoutes]), logger);
}
