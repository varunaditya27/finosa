import { HttpError } from "../../infrastructure/http/http-error.ts";
import { invalidField } from "../../infrastructure/http/request-body.ts";
import type { PendingSuggestion, Resolution, ResolvedSuggestion, SuggestionRepository } from "./suggestions.repository.ts";

export interface SuggestionService {
  listPending(userId: string): Promise<PendingSuggestion[]>;
  resolve(userId: string, id: string, resolution: Resolution): Promise<ResolvedSuggestion>;
}

export function createSuggestionService(suggestions: SuggestionRepository): SuggestionService {
  return {
    listPending: (userId) => suggestions.listPending(userId),

    async resolve(userId, id, resolution) {
      const result = await suggestions.resolve(userId, id, resolution);
      switch (result.outcome) {
        case "done":
          return result.suggestion;
        case "not_found":
          throw new HttpError(404, "Not Found");
        case "already_resolved":
          throw new HttpError(409, "Conflict", { detail: "This suggestion was already resolved." });
        case "transaction_changed":
          throw new HttpError(409, "Conflict", { detail: "This transaction was categorised or voided since the suggestion was made." });
        case "bad_category":
          throw invalidField("categoryId", "unknown category, or not of the transaction's kind");
      }
    },
  };
}
