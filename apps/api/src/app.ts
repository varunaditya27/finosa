import type { RequestListener } from "node:http";
import type { Logger } from "pino";
import type { PrismaClient } from "./infrastructure/database/generated/client.ts";
import { withRequestHandling } from "./infrastructure/http/pipeline.ts";
import { createRouter } from "./infrastructure/http/router.ts";
import { createAccountRepository } from "./modules/accounts/accounts.repository.ts";
import { createAccountRoutes } from "./modules/accounts/accounts.routes.ts";
import { createAccountService } from "./modules/accounts/accounts.service.ts";
import { healthRoutes } from "./modules/health/health.routes.ts";

export function createApp({ logger, db }: { logger: Logger; db: PrismaClient }): RequestListener {
  const accountService = createAccountService(createAccountRepository(db));
  return withRequestHandling(createRouter([...healthRoutes, ...createAccountRoutes(accountService)]), logger);
}
