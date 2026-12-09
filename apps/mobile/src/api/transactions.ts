import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { randomUUID } from "expo-crypto";
import { useState } from "react";
import type { Transaction, TxKind } from "@/domain/types";
import { apiFetch } from "./client";
import { createKeyKeeper } from "./idempotency";
import { pageFromJson, transactionFromJson, type TransactionJson, type TransactionPageJson } from "./mappers";
import { transactionListQuery, type TransactionFilter } from "./transaction-query";

export const useTransactions = (filter: TransactionFilter) =>
  useInfiniteQuery({
    queryKey: ["transactions", filter],
    queryFn: async ({ pageParam }) =>
      pageFromJson(await apiFetch<TransactionPageJson>(`/api/v1/transactions${transactionListQuery(filter, pageParam)}`)),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });

export function useCreateTransaction() {
  const queryClient = useQueryClient();
  const [keeper] = useState(() => createKeyKeeper(randomUUID));
  return useMutation({
    mutationFn: async (transaction: Omit<Transaction, "id" | "kind" | "counterpartAccountId"> & { kind: TxKind }) => {
      const body = {
        accountId: transaction.accountId,
        kind: transaction.kind,
        amountMinor: transaction.amount.toString(),
        effectiveDate: transaction.date,
        description: transaction.description === "" ? undefined : transaction.description,
        categoryId: transaction.categoryId ?? undefined,
      };
      return transactionFromJson(
        await apiFetch<TransactionJson>("/api/v1/transactions", {
          method: "POST",
          body,
          headers: { "Idempotency-Key": keeper.keyFor(body) },
        }),
      );
    },
    // A new transaction changes balances, the history and the monthly totals, so everything is fetched again.
    onSuccess: () => queryClient.invalidateQueries(),
  });
}

export function useSetCategory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, categoryId }: { id: string; categoryId: string | null }) =>
      apiFetch<TransactionJson>(`/api/v1/transactions/${id}`, { method: "PATCH", body: { categoryId } }),
    // The monthly totals and the category filter both depend on this, so everything is fetched again.
    onSuccess: () => queryClient.invalidateQueries(),
  });
}
