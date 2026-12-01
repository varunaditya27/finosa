import { describe, expect, it } from "vitest";
import { amountMinorSchema } from "./money.ts";

describe("amountMinorSchema", () => {
  it.each([
    ["1", 1n],
    ["12550", 12550n],
    ["99999999999999", 99999999999999n],
  ])("accepts %s as %s paise", (text, expected) => {
    expect(amountMinorSchema.parse(text)).toBe(expected);
  });

  it.each(["0", "-100", "12550.5", "1e3", "12,550", " 12550", "012", "", "100000000000000", "₹125"])(
    "rejects %j",
    (text) => {
      expect(amountMinorSchema.safeParse(text).success).toBe(false);
    },
  );

  it("rejects a JSON number so floating point never enters", () => {
    expect(amountMinorSchema.safeParse(12550).success).toBe(false);
    expect(amountMinorSchema.safeParse(null).success).toBe(false);
  });
});
