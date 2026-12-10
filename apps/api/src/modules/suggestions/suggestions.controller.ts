import { z } from "zod";
import { HttpError } from "../../infrastructure/http/http-error.ts";
import { getCurrentUser } from "../../infrastructure/http/current-user.ts";
import { parseWith, readJsonBody } from "../../infrastructure/http/request-body.ts";
import { sendJson } from "../../infrastructure/http/response.ts";
import type { RouteHandler } from "../../infrastructure/http/router.ts";
import type { Resolution, ResolvedSuggestion } from "./suggestions.repository.ts";
import type { SuggestionService } from "./suggestions.service.ts";

const correctSchema = z.strictObject({ categoryId: z.uuid() });

const resolvedJson = (s: ResolvedSuggestion) => ({ ...s, resolvedAt: s.resolvedAt.toISOString() });

export function createSuggestionController(service: SuggestionService) {
  const list: RouteHandler = async (req, res) => {
    const items = await service.listPending(getCurrentUser(req));
    sendJson(res, 200, {
      items: items.map((s) => ({ ...s, transaction: { ...s.transaction, amountMinor: s.transaction.amountMinor.toString() } })),
    });
  };

  const resolve =
    (action: Resolution["action"]): RouteHandler =>
    async (req, res, params) => {
      // a malformed id cannot match anything, so answer 404 like a missing one
      const id = z.uuid().safeParse(params.id);
      if (!id.success) throw new HttpError(404, "Not Found");
      const resolution: Resolution =
        action === "correct" ? { action, categoryId: parseWith(correctSchema, await readJsonBody(req)).categoryId } : { action };

      sendJson(res, 200, resolvedJson(await service.resolve(getCurrentUser(req), id.data, resolution)));
    };

  return { list, accept: resolve("accept"), correct: resolve("correct"), dismiss: resolve("dismiss") };
}
