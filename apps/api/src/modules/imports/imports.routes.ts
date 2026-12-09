import type { Route } from "../../infrastructure/http/router.ts";
import { createImportController } from "./imports.controller.ts";
import type { ImportService } from "./imports.service.ts";

export function createImportRoutes(service: ImportService): Route[] {
  const controller = createImportController(service);
  return [
    { method: "POST", path: "/imports/preview", handler: controller.preview },
    { method: "POST", path: "/imports/commit", handler: controller.commit },
  ];
}
