import type { Account, AccountType, Category, Transaction, TxKind } from "@/domain/types";

export type AccountJson = {
  id: string;
  name: string;
  type: AccountType;
  currency: string;
  openingBalanceMinor: string;
  openingBalanceDate: string;
  balanceMinor: string;
  createdAt: string;
};

export type TransactionJson = {
  id: string;
  accountId: string;
  kind: TxKind;
  amountMinor: string;
  currency: string;
  status: "posted" | "voided";
  effectiveDate: string;
  description: string | null;
  categoryId: string | null;
  replacesId: string | null;
  createdAt: string;
};

export type CategoryJson = { id: string; name: string; kind: TxKind };

export type AccountWithBalance = Account & { balance: bigint };

// The server sends money as text because JSON numbers lose exactness; this is the one place it becomes a bigint.
export const accountFromJson = (json: AccountJson): AccountWithBalance => ({
  id: json.id,
  name: json.name,
  type: json.type,
  openingBalance: BigInt(json.openingBalanceMinor),
  openingDate: json.openingBalanceDate,
  balance: BigInt(json.balanceMinor),
});

export const transactionFromJson = (json: TransactionJson): Transaction => ({
  id: json.id,
  accountId: json.accountId,
  kind: json.kind,
  amount: BigInt(json.amountMinor),
  date: json.effectiveDate,
  description: json.description ?? "",
  categoryId: json.categoryId,
});

export const categoryFromJson = (json: CategoryJson): Category => ({ id: json.id, name: json.name, kind: json.kind });
