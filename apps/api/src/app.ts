import type { RequestListener } from "node:http";
import type { Logger } from "pino";
import type { PrismaClient } from "./infrastructure/database/generated/client.ts";
import { withCors } from "./infrastructure/http/cors.ts";
import { withRequestHandling } from "./infrastructure/http/pipeline.ts";
import { createRouter, type Route } from "./infrastructure/http/router.ts";
import { createAccountRepository } from "./modules/accounts/accounts.repository.ts";
import { createAccountRoutes } from "./modules/accounts/accounts.routes.ts";
import { createAccountService } from "./modules/accounts/accounts.service.ts";
import { createCategoryRepository } from "./modules/categories/categories.repository.ts";
import { createCategoryRoutes } from "./modules/categories/categories.routes.ts";
import { createTransactionRepository } from "./modules/transactions/transactions.repository.ts";
import { createImportRepository } from "./modules/imports/imports.repository.ts";
import { createImportRoutes } from "./modules/imports/imports.routes.ts";
import { createImportService } from "./modules/imports/imports.service.ts";
import { createTransferRepository } from "./modules/transfers/transfers.repository.ts";
import { createTransferRoutes } from "./modules/transfers/transfers.routes.ts";
import { createTransferService } from "./modules/transfers/transfers.service.ts";
import { createTransactionRoutes } from "./modules/transactions/transactions.routes.ts";
import { createTransactionService } from "./modules/transactions/transactions.service.ts";
import { createSummaryRepository } from "./modules/summaries/summaries.repository.ts";
import { createSummaryRoutes } from "./modules/summaries/summaries.routes.ts";
import { createSummaryService } from "./modules/summaries/summaries.service.ts";
import { createSuggestionRepository } from "./modules/suggestions/suggestions.repository.ts";
import { createSuggestionRoutes } from "./modules/suggestions/suggestions.routes.ts";
import { createSuggestionService } from "./modules/suggestions/suggestions.service.ts";
import { createRecurringRepository } from "./modules/recurring/recurring.repository.ts";
import { createRecurringRoutes } from "./modules/recurring/recurring.routes.ts";
import { createRecurringService } from "./modules/recurring/recurring.service.ts";
import { createAuthRoutes } from "./modules/auth/auth.routes.ts";
import { createAuthService } from "./modules/auth/auth.service.ts";
import { requireSession } from "./modules/auth/require-session.ts";
import { createLoginLimiter } from "./modules/auth/login-limiter.ts";
import { createSessionService } from "./modules/auth/sessions.ts";
import { healthRoutes } from "./modules/health/health.routes.ts";

const API_PREFIX = "/api/v1";
const underApiPrefix = (routes: Route[]): Route[] => routes.map((r) => ({ ...r, path: API_PREFIX + r.path }));

export function createApp({
  logger,
  db,
  trustedProxyHops = 0,
  allowedOrigins = [],
}: {
  logger: Logger;
  db: PrismaClient;
  trustedProxyHops?: number;
  allowedOrigins?: string[];
}): RequestListener {
  const accountService = createAccountService(createAccountRepository(db));
  const transactionService = createTransactionService({
    transactions: createTransactionRepository(db),
    accounts: accountService,
  });
  const summaryService = createSummaryService({ summaries: createSummaryRepository(db), accounts: accountService });
  const importService = createImportService({ imports: createImportRepository(db), accounts: accountService });
  const transferService = createTransferService({ transfers: createTransferRepository(db), accounts: accountService });
  const sessionService = createSessionService(db);
  const routes = requireSession([
    ...healthRoutes,
    ...underApiPrefix([
      ...createAuthRoutes(createAuthService(db, sessionService), sessionService, createLoginLimiter(db), trustedProxyHops),
      ...createAccountRoutes(accountService),
      ...createTransactionRoutes(transactionService),
      ...createSummaryRoutes(summaryService),
      ...createImportRoutes(importService),
      ...createTransferRoutes(transferService),
      ...createCategoryRoutes(createCategoryRepository(db)),
      ...createSuggestionRoutes(createSuggestionService(createSuggestionRepository(db))),
      ...createRecurringRoutes(createRecurringService(createRecurringRepository(db))),
    ]),
  ], sessionService);
  return withCors(withRequestHandling(createRouter(routes), logger), allowedOrigins);
}
