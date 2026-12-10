import type { Route } from "../../infrastructure/http/router.ts";
import { createSuggestionController } from "./suggestions.controller.ts";
import type { SuggestionService } from "./suggestions.service.ts";

export function createSuggestionRoutes(service: SuggestionService): Route[] {
  const controller = createSuggestionController(service);
  return [
    { method: "GET", path: "/suggestions", handler: controller.list },
    { method: "POST", path: "/suggestions/:id/accept", handler: controller.accept },
    { method: "POST", path: "/suggestions/:id/correct", handler: controller.correct },
    { method: "POST", path: "/suggestions/:id/dismiss", handler: controller.dismiss },
  ];
}
