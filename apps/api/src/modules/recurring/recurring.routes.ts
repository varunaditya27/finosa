import type { Route } from "../../infrastructure/http/router.ts";
import { createRecurringController } from "./recurring.controller.ts";
import type { RecurringService } from "./recurring.service.ts";

export function createRecurringRoutes(service: RecurringService): Route[] {
  const controller = createRecurringController(service);
  return [
    { method: "GET", path: "/recurring", handler: controller.list },
    { method: "POST", path: "/recurring/:id/confirm", handler: controller.confirm },
    { method: "POST", path: "/recurring/:id/dismiss", handler: controller.dismiss },
  ];
}
