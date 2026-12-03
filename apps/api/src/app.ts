import type { RequestListener } from "node:http";
import type { Logger } from "pino";
import type { PrismaClient } from "./infrastructure/database/generated/client.ts";
import { withRequestHandling } from "./infrastructure/http/pipeline.ts";
import { createRouter, type Route } from "./infrastructure/http/router.ts";
import { createAccountRepository } from "./modules/accounts/accounts.repository.ts";
import { createAccountRoutes } from "./modules/accounts/accounts.routes.ts";
import { createAccountService } from "./modules/accounts/accounts.service.ts";
import { createTransactionRepository } from "./modules/transactions/transactions.repository.ts";
import { createTransactionRoutes } from "./modules/transactions/transactions.routes.ts";
import { createTransactionService } from "./modules/transactions/transactions.service.ts";
import { healthRoutes } from "./modules/health/health.routes.ts";

const API_PREFIX = "/api/v1";
const underApiPrefix = (routes: Route[]): Route[] => routes.map((r) => ({ ...r, path: API_PREFIX + r.path }));

export function createApp({ logger, db }: { logger: Logger; db: PrismaClient }): RequestListener {
  const accountService = createAccountService(createAccountRepository(db));
  const transactionService = createTransactionService({
    transactions: createTransactionRepository(db),
    accounts: accountService,
  });
  const routes = [...healthRoutes, ...underApiPrefix([...createAccountRoutes(accountService), ...createTransactionRoutes(transactionService)])];
  return withRequestHandling(createRouter(routes), logger);
}
