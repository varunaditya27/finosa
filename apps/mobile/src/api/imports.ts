import { useMutation, useQueryClient } from "@tanstack/react-query";
import { randomUUID } from "expo-crypto";
import { useState } from "react";
import { apiFetch } from "./client";
import { createKeyKeeper } from "./idempotency";
import { previewFromJson, type ImportBatchJson, type ImportPreviewJson } from "./mappers";

type FileInput = { accountId: string; csv: string };

export const usePreviewImport = () =>
  useMutation({
    mutationFn: async (input: FileInput) =>
      previewFromJson(await apiFetch<ImportPreviewJson>("/api/v1/imports/preview", { method: "POST", body: input })),
  });

export function useCommitImport() {
  const queryClient = useQueryClient();
  const [keeper] = useState(() => createKeyKeeper(randomUUID));
  return useMutation({
    mutationFn: (input: FileInput & { keepLines: number[] }) =>
      apiFetch<ImportBatchJson>("/api/v1/imports/commit", {
        method: "POST",
        body: input,
        headers: { "Idempotency-Key": keeper.keyFor(input) },
      }),
    // Imported rows change balances, the history and the monthly totals, so everything is fetched again.
    onSuccess: () => queryClient.invalidateQueries(),
  });
}
