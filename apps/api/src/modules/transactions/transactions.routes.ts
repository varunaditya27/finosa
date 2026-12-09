import type { Route } from "../../infrastructure/http/router.ts";
import { createTransactionController } from "./transactions.controller.ts";
import type { TransactionService } from "./transactions.service.ts";

export function createTransactionRoutes(service: TransactionService): Route[] {
  const controller = createTransactionController(service);
  return [
    { method: "POST", path: "/transactions", handler: controller.record },
    { method: "POST", path: "/transactions/:id/corrections", handler: controller.correct },
    { method: "PATCH", path: "/transactions/:id", handler: controller.setCategory },
    { method: "GET", path: "/transactions", handler: controller.list },
  ];
}
