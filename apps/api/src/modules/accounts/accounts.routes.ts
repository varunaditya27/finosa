import type { Route } from "../../infrastructure/http/router.ts";
import { createAccountController } from "./accounts.controller.ts";
import type { AccountService } from "./accounts.service.ts";

export function createAccountRoutes(service: AccountService): Route[] {
  const controller = createAccountController(service);
  return [
    { method: "POST", path: "/accounts", handler: controller.create },
    { method: "GET", path: "/accounts", handler: controller.list },
    { method: "GET", path: "/accounts/:id", handler: controller.get },
    { method: "GET", path: "/accounts/:id/balance", handler: controller.balance },
  ];
}
