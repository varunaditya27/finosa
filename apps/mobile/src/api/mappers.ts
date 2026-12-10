import type { Duplicate, ImportBatch, ImportedRow, ImportPreview, PreviewRow } from "@/domain/imports";
import type { Account, AccountType, Category, Frequency, RepeatingPayment, Suggestion, Transaction, TransferKind, TxKind } from "@/domain/types";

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
  kind: TxKind | TransferKind;
  amountMinor: string;
  currency: string;
  status: "posted" | "voided";
  effectiveDate: string;
  description: string | null;
  categoryId: string | null;
  replacesId: string | null;
  transferId: string | null;
  counterpartAccountId: string | null;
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
  counterpartAccountId: json.counterpartAccountId,
});

export const categoryFromJson = (json: CategoryJson): Category => ({ id: json.id, name: json.name, kind: json.kind });

export type TransactionPageJson = {
  items: TransactionJson[];
  nextCursor: string | null;
  totals: { count: number; incomeMinor: string; expenseMinor: string };
};

export type TransactionPage = {
  items: Transaction[];
  nextCursor: string | null;
  /** Over everything the filter matches, not just this page. */
  totals: { count: number; income: bigint; expense: bigint };
};

export const pageFromJson = (json: TransactionPageJson): TransactionPage => ({
  items: json.items.map(transactionFromJson),
  nextCursor: json.nextCursor,
  totals: { count: json.totals.count, income: BigInt(json.totals.incomeMinor), expense: BigInt(json.totals.expenseMinor) },
});

export type MonthlySummaryJson = {
  month: string;
  incomeMinor: string;
  expenseMinor: string;
  expenseByCategory: { categoryId: string | null; name: string; amountMinor: string }[];
};

export type MonthlySummary = {
  income: bigint;
  expense: bigint;
  /** Largest first. A null categoryId is the Uncategorized bucket. */
  expenseByCategory: { categoryId: string | null; name: string; total: bigint }[];
};

export const summaryFromJson = (json: MonthlySummaryJson): MonthlySummary => ({
  income: BigInt(json.incomeMinor),
  expense: BigInt(json.expenseMinor),
  expenseByCategory: json.expenseByCategory.map((c) => ({ categoryId: c.categoryId, name: c.name, total: BigInt(c.amountMinor) })),
});

type ImportedRowJson = Omit<ImportedRow, "amount"> & { amountMinor: string };
type PreviewRowJson =
  | { line: number; status: "new"; row: ImportedRowJson }
  | { line: number; status: "duplicate"; row: ImportedRowJson; duplicate: Duplicate }
  | Extract<PreviewRow, { status: "error" }>;
export type ImportPreviewJson = Omit<ImportPreview, "rows"> & { rows: PreviewRowJson[] };
export type ImportBatchJson = ImportBatch & { id: string };

export const previewFromJson = (json: ImportPreviewJson): ImportPreview => ({
  ...json,
  rows: json.rows.map((row): PreviewRow => {
    if (!("row" in row)) return row;
    const { amountMinor, ...rest } = row.row;
    return { ...row, row: { ...rest, amount: BigInt(amountMinor) } };
  }),
});

export type SuggestionJson = {
  id: string;
  transactionId: string;
  category: { id: string; name: string };
  confidence: number;
  reason: string;
  model: string;
  modelVersion: string;
  transaction: { kind: TxKind; amountMinor: string; effectiveDate: string; description: string | null; merchant: string | null };
};

export const suggestionFromJson = (json: SuggestionJson): Suggestion => ({
  id: json.id,
  transactionId: json.transactionId,
  kind: json.transaction.kind,
  categoryId: json.category.id,
  categoryName: json.category.name,
  reason: json.reason,
  amount: BigInt(json.transaction.amountMinor),
  date: json.transaction.effectiveDate,
  description: json.transaction.description ?? json.transaction.merchant ?? "",
});

export type RepeatingPaymentJson = {
  id: string;
  kind: TxKind;
  label: string;
  frequency: Frequency;
  typicalAmountMinor: string;
  lastDate: string;
  nextExpectedDate: string;
  occurrences: number;
  confidence: number;
  reason: string;
  model: string;
  modelVersion: string;
  status: "pending" | "confirmed";
};

export const repeatingPaymentFromJson = (json: RepeatingPaymentJson): RepeatingPayment => ({
  id: json.id,
  kind: json.kind,
  label: json.label,
  frequency: json.frequency,
  amount: BigInt(json.typicalAmountMinor),
  nextDate: json.nextExpectedDate,
  occurrences: json.occurrences,
  status: json.status,
});
