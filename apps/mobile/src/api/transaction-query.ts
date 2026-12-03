import { UNCATEGORIZED } from "@/domain/categories";
import { monthRange } from "@/domain/dates";

export type TransactionFilter = { month?: string; /** A category id, or UNCATEGORIZED. */ category?: string };

const PAGE_SIZE = 50;

// Built by hand: React Native's URLSearchParams has been incomplete, and this behaves the same everywhere.
export function transactionListQuery({ month, category }: TransactionFilter, cursor: string | null): string {
  const parts = [`limit=${PAGE_SIZE}`];
  if (month) {
    const { from, to } = monthRange(month);
    parts.push(`from=${from}`, `to=${to}`);
  }
  if (category === UNCATEGORIZED) parts.push("uncategorized=true");
  else if (category) parts.push(`categoryId=${encodeURIComponent(category)}`);
  if (cursor) parts.push(`cursor=${encodeURIComponent(cursor)}`);
  return `?${parts.join("&")}`;
}
