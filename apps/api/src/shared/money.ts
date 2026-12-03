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
