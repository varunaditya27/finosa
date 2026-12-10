export type TxKind = "income" | "expense";
export type TransferKind = "transfer_in" | "transfer_out";

export type AccountType = "bank" | "wallet" | "cash" | "other";

export type Account = {
  id: string;
  name: string;
  type: AccountType;
  /** Whole paise. */
  openingBalance: bigint;
  /** Calendar date, YYYY-MM-DD. */
  openingDate: string;
};

export type Category = { id: string; name: string; kind: TxKind };

export type Transaction = {
  id: string;
  accountId: string;
  kind: TxKind | TransferKind;
  /** Whole paise, never negative. The kind says which way it moves the balance. */
  amount: bigint;
  /** Calendar date, YYYY-MM-DD. */
  date: string;
  description: string;
  categoryId: string | null;
  /** On a transfer leg: the account on the other side. */
  counterpartAccountId: string | null;
};

export const ACCOUNT_TYPE_LABEL: Record<AccountType, string> = {
  bank: "Bank account",
  wallet: "Wallet",
  cash: "Cash",
  other: "Other",
};

/** A guess at a transaction's category, waiting for the person's answer. */
export type Suggestion = {
  id: string;
  transactionId: string;
  kind: TxKind;
  categoryId: string;
  categoryName: string;
  reason: string;
  /** Whole paise. */
  amount: bigint;
  date: string;
  description: string;
};

export type Frequency = "weekly" | "monthly";

export const FREQUENCY_LABEL: Record<Frequency, string> = { weekly: "every week", monthly: "every month" };

/** A payment the server noticed coming back on a regular schedule. */
export type RepeatingPayment = {
  id: string;
  kind: TxKind;
  label: string;
  frequency: Frequency;
  /** Whole paise. */
  amount: bigint;
  nextDate: string;
  occurrences: number;
  status: "pending" | "confirmed";
};
