import type { Transaction } from "./types";

export const isTransfer = (kind: Transaction["kind"]) => kind === "transfer_in" || kind === "transfer_out";

/** "Savings → Wallet", the same from either leg. */
export function transferLabel(
  leg: Pick<Transaction, "kind" | "accountId" | "counterpartAccountId">,
  accountNames: Record<string, string>,
): string {
  const own = accountNames[leg.accountId] ?? "Unknown account";
  const other = (leg.counterpartAccountId && accountNames[leg.counterpartAccountId]) || "Unknown account";
  return leg.kind === "transfer_out" ? `${own} → ${other}` : `${other} → ${own}`;
}
