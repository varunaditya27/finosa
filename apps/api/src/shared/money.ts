import { z } from "zod";

// Whole paise written as digits: no sign, no decimals, no leading zero, at most 14 digits (under 1 trillion rupees).
// Sent as text because JSON numbers are floating point and a bigint cannot be written to JSON at all.
export const amountMinorSchema = z
  .string()
  .regex(/^[1-9][0-9]{0,13}$/, 'must be whole paise written as digits, for example "12550"')
  .transform((digits) => BigInt(digits));

// Same digit rules, but zero is allowed: an account can start empty.
export const balanceMinorSchema = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,13})$/, 'must be whole paise written as digits, for example "0" or "12550"')
  .transform((digits) => BigInt(digits));

// Rupees as people write them in a file ("1250.50"), turned into paise by moving the decimal point in the text.
// Returns null when the text breaks the rules; the digit rules above decide zero and the size limit.
export function rupeesToMinor(text: string): bigint | null {
  const match = /^(0|[1-9][0-9]*)(?:\.([0-9]{1,2}))?$/.exec(text);
  if (!match) return null;
  const paise = BigInt(match[1] + (match[2] ?? "").padEnd(2, "0")).toString();
  const result = amountMinorSchema.safeParse(paise);
  return result.success ? result.data : null;
}
