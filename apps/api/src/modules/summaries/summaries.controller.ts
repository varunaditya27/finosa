import { z } from "zod";
import { getCurrentUser } from "../../infrastructure/http/current-user.ts";
import { parseWith } from "../../infrastructure/http/request-body.ts";
import { sendJson } from "../../infrastructure/http/response.ts";
import type { RouteHandler } from "../../infrastructure/http/router.ts";
import type { SummaryService } from "./summaries.service.ts";

const monthlyQuerySchema = z.strictObject({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "must be a month written YYYY-MM"),
  accountId: z.uuid().optional(),
});

export function createSummaryController(service: SummaryService) {
  const monthly: RouteHandler = async (req, res) => {
    const query = parseWith(monthlyQuerySchema, Object.fromEntries(new URL(req.url ?? "/", "http://localhost").searchParams));
    const result = await service.monthly(getCurrentUser(req), query);
    sendJson(res, 200, {
      month: query.month,
      incomeMinor: result.incomeMinor.toString(),
      expenseMinor: result.expenseMinor.toString(),
      expenseByCategory: result.expenseByCategory.map((c) => ({ ...c, amountMinor: c.amountMinor.toString() })),
    });
  };

  return { monthly };
}
