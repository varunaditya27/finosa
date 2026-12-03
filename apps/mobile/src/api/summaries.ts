import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "./client";
import { summaryFromJson, type MonthlySummaryJson } from "./mappers";

export const useMonthlySummary = (month: string) =>
  useQuery({
    queryKey: ["summaries", "monthly", month],
    queryFn: async () => summaryFromJson(await apiFetch<MonthlySummaryJson>(`/api/v1/summaries/monthly?month=${month}`)),
  });
