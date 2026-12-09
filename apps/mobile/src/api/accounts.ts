import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Account } from "@/domain/types";
import { apiFetch } from "./client";
import { accountFromJson, type AccountJson } from "./mappers";

export const accountsKey = ["accounts"] as const;

export const useAccounts = () =>
  useQuery({
    queryKey: accountsKey,
    queryFn: async () => (await apiFetch<AccountJson[]>("/api/v1/accounts")).map(accountFromJson),
  });

export function useCreateAccount() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (account: Omit<Account, "id">) =>
      accountFromJson(
        await apiFetch<AccountJson>("/api/v1/accounts", {
          method: "POST",
          body: {
            name: account.name,
            type: account.type,
            openingBalanceMinor: account.openingBalance.toString(),
            openingBalanceDate: account.openingDate,
          },
        }),
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: accountsKey }),
  });
}

/** The balance of one account on a past day, worked out by the server from the records. */
export const useBalanceOn = () =>
  useMutation({
    mutationFn: async ({ id, asOf }: { id: string; asOf: string }) =>
      BigInt((await apiFetch<{ balanceMinor: string }>(`/api/v1/accounts/${id}/balance?asOf=${asOf}`)).balanceMinor),
  });
