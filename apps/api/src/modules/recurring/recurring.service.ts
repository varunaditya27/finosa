import { HttpError } from "../../infrastructure/http/http-error.ts";
import type { RecurringCandidate, RecurringRepository } from "./recurring.repository.ts";

export interface RecurringService {
  list(userId: string, status: "pending" | "confirmed"): Promise<RecurringCandidate[]>;
  resolve(userId: string, id: string, action: "confirm" | "dismiss"): Promise<RecurringCandidate>;
}

export function createRecurringService(recurring: RecurringRepository): RecurringService {
  return {
    list: (userId, status) => recurring.list(userId, status),

    async resolve(userId, id, action) {
      const result = await recurring.resolve(userId, id, action);
      if (result.outcome === "done") return result.candidate;
      if (result.outcome === "not_found") throw new HttpError(404, "Not Found");
      throw new HttpError(409, "Conflict", { detail: "This repeating payment was already confirmed or dismissed." });
    },
  };
}
