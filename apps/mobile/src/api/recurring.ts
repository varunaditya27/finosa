import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "./client";
import { repeatingPaymentFromJson, type RepeatingPaymentJson } from "./mappers";

export const useRepeatingPayments = (status: "pending" | "confirmed") =>
  useQuery({
    queryKey: ["recurring", status],
    queryFn: async () =>
      (await apiFetch<{ items: RepeatingPaymentJson[] }>(`/api/v1/recurring?status=${status}`)).items.map(repeatingPaymentFromJson),
  });

export function useAnswerRepeatingPayment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action }: { id: string; action: "confirm" | "dismiss" }) =>
      apiFetch(`/api/v1/recurring/${id}/${action}`, { method: "POST" }),
    // Only the two lists change: an answer is recorded and nothing in the ledger moves. A 409 also means a stale list.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["recurring"] }),
  });
}
