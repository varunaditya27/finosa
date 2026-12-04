import { describe, expect, it } from "vitest";
import { amountMinorSchema, balanceMinorSchema, rupeesToMinor } from "./money.ts";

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

describe("balanceMinorSchema", () => {
  it.each([
    ["0", 0n],
    ["1", 1n],
    ["99999999999999", 99999999999999n],
  ])("accepts %s as %s paise", (text, expected) => {
    expect(balanceMinorSchema.parse(text)).toBe(expected);
  });

  it.each(["-1", "00", "012", "1.5", "", "100000000000000", " 0"])("rejects %j", (text) => {
    expect(balanceMinorSchema.safeParse(text).success).toBe(false);
  });

  it("rejects a JSON number", () => {
    expect(balanceMinorSchema.safeParse(0).success).toBe(false);
  });
});

describe("rupeesToMinor", () => {
  it.each([
    ["1250.50", 125050n],
    ["1250", 125000n],
    ["0.5", 50n],
    ["0.50", 50n],
    ["0.05", 5n],
    ["0.01", 1n],
    ["999999999999.99", 99999999999999n],
  ])("reads %s as %s paise", (text, expected) => {
    expect(rupeesToMinor(text)).toBe(expected);
  });

  it.each(["0", "0.00", "-5", "+5", "1,250", "₹5", "1.234", "1.", ".5", "007", "1e3", " 5", "5 ", "", "1000000000000.00"])(
    "rejects %j",
    (text) => {
      expect(rupeesToMinor(text)).toBeNull();
    },
  );
});
