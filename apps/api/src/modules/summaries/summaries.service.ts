import { invalidField } from "../../infrastructure/http/request-body.ts";
import type { AccountService } from "../accounts/accounts.service.ts";
import type { SummaryRepository } from "./summaries.repository.ts";

export function createSummaryService({ summaries, accounts }: { summaries: SummaryRepository; accounts: AccountService }) {
  return {
    async monthly(userId: string, { month, accountId }: { month: string; accountId?: string }) {
      // an account that is missing and one that belongs to someone else look identical on purpose
      if (accountId && !(await accounts.get(userId, accountId))) throw invalidField("accountId", "unknown account");
      const [year, number] = month.split("-").map(Number) as [number, number];
      // day 0 of the next month is the last day of this one
      const lastDay = new Date(Date.UTC(year, number, 0)).getUTCDate();
      return summaries.monthly(userId, { from: `${month}-01`, to: `${month}-${String(lastDay).padStart(2, "0")}`, accountId });
    },
  };
}

export type SummaryService = ReturnType<typeof createSummaryService>;
