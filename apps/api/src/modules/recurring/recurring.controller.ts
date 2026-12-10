import { z } from "zod";
import { getCurrentUser } from "../../infrastructure/http/current-user.ts";
import { HttpError } from "../../infrastructure/http/http-error.ts";
import { parseWith } from "../../infrastructure/http/request-body.ts";
import { sendJson } from "../../infrastructure/http/response.ts";
import type { RouteHandler } from "../../infrastructure/http/router.ts";
import type { RecurringCandidate } from "./recurring.repository.ts";
import type { RecurringService } from "./recurring.service.ts";

// A dismissed candidate is never shown again, so it cannot be asked for.
const listQuerySchema = z.strictObject({ status: z.enum(["pending", "confirmed"]).default("pending") });

const toJson = (c: RecurringCandidate) => ({ ...c, typicalAmountMinor: c.typicalAmountMinor.toString() });

export function createRecurringController(service: RecurringService) {
  const list: RouteHandler = async (req, res) => {
    const { status } = parseWith(listQuerySchema, Object.fromEntries(new URL(req.url ?? "/", "http://localhost").searchParams));
    sendJson(res, 200, { items: (await service.list(getCurrentUser(req), status)).map(toJson) });
  };

  const resolve =
    (action: "confirm" | "dismiss"): RouteHandler =>
    async (req, res, params) => {
      // a malformed id cannot match anything, so answer 404 like a missing one
      const id = z.uuid().safeParse(params.id);
      if (!id.success) throw new HttpError(404, "Not Found");
      sendJson(res, 200, toJson(await service.resolve(getCurrentUser(req), id.data, action)));
    };

  return { list, confirm: resolve("confirm"), dismiss: resolve("dismiss") };
}
