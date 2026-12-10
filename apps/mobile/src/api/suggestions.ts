import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "./client";
import { suggestionFromJson, type SuggestionJson } from "./mappers";

export const useSuggestions = () =>
  useQuery({
    queryKey: ["suggestions"],
    queryFn: async () => (await apiFetch<{ items: SuggestionJson[] }>("/api/v1/suggestions")).items.map(suggestionFromJson),
  });

type Answer = { id: string } & ({ action: "accept" | "dismiss" } | { action: "correct"; categoryId: string });

export function useAnswerSuggestion() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (answer: Answer) =>
      apiFetch(`/api/v1/suggestions/${answer.id}/${answer.action}`, {
        method: "POST",
        body: answer.action === "correct" ? { categoryId: answer.categoryId } : undefined,
      }),
    // Accepting or correcting sets the transaction's category, which moves the totals and the category filter. A 409 means the
    // list on screen was stale. Either way everything is fetched again.
    onSettled: () => queryClient.invalidateQueries(),
  });
}
