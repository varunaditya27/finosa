import { formatDay, isValidDate } from "./dates";

/** Why a transaction or account date cannot be used, or null if it is fine. */
export function dateProblem(date: string, today: string, notBefore?: string): string | null {
  if (!isValidDate(date)) return "Enter a real date as YYYY-MM-DD, for example 2026-11-07.";
  if (date > today) return "Dates after today are not supported yet.";
  if (notBefore && date < notBefore) return `This account is counted from ${formatDay(notBefore)}. Pick that day or later.`;
  return null;
}
