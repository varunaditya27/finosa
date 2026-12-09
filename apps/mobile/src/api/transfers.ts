import { useMutation, useQueryClient } from "@tanstack/react-query";
import { randomUUID } from "expo-crypto";
import { useState } from "react";
import { apiFetch } from "./client";
import { createKeyKeeper } from "./idempotency";

type NewTransfer = { fromAccountId: string; toAccountId: string; amount: bigint; date: string; description: string };

export function useCreateTransfer() {
  const queryClient = useQueryClient();
  const [keeper] = useState(() => createKeyKeeper(randomUUID));
  return useMutation({
    mutationFn: (transfer: NewTransfer) => {
      const body = {
        fromAccountId: transfer.fromAccountId,
        toAccountId: transfer.toAccountId,
        amountMinor: transfer.amount.toString(),
        effectiveDate: transfer.date,
        description: transfer.description === "" ? undefined : transfer.description,
      };
      return apiFetch<{ id: string }>("/api/v1/transfers", {
        method: "POST",
        body,
        headers: { "Idempotency-Key": keeper.keyFor(body) },
      });
    },
    // A transfer changes two balances and the history, so everything is fetched again.
    onSuccess: () => queryClient.invalidateQueries(),
  });
}
