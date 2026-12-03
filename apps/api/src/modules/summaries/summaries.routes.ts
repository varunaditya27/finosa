import type { Route } from "../../infrastructure/http/router.ts";
import { createSummaryController } from "./summaries.controller.ts";
import type { SummaryService } from "./summaries.service.ts";

export function createSummaryRoutes(service: SummaryService): Route[] {
  const controller = createSummaryController(service);
  return [{ method: "GET", path: "/summaries/monthly", handler: controller.monthly }];
}
