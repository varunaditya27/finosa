import type { Route } from "../../infrastructure/http/router.ts";
import { createTransferController } from "./transfers.controller.ts";
import type { TransferService } from "./transfers.service.ts";

export function createTransferRoutes(service: TransferService): Route[] {
  return [{ method: "POST", path: "/transfers", handler: createTransferController(service).record }];
}
