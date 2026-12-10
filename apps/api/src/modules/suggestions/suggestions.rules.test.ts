import { describe, expect, it } from "vitest";
import { LABELED_EXAMPLES } from "./suggestions.examples.ts";
import { suggestCategory } from "./suggestions.rules.ts";

describe("rule-based category suggestion", () => {
  it.each(LABELED_EXAMPLES)("$input.merchant / $input.description -> $expected", ({ input, expected }) => {
    expect(suggestCategory(input)?.categoryName ?? null).toBe(expected);
  });

  it("states how it decided, so the user can judge the guess", () => {
    const suggestion = suggestCategory({ kind: "expense", merchant: "SWIGGY BLR 4821", description: null });
    expect(suggestion).toMatchObject({
      categoryName: "Food and groceries",
      model: "rules",
      modelVersion: "1",
      reason: 'merchant contains "swiggy"',
    });
    expect(suggestion!.confidence).toBeGreaterThan(0);
    expect(suggestion!.confidence).toBeLessThanOrEqual(1);
  });

  it("trusts the merchant more than the free-text description", () => {
    const fromMerchant = suggestCategory({ kind: "expense", merchant: "SWIGGY", description: null })!;
    const fromDescription = suggestCategory({ kind: "expense", merchant: null, description: "UPI/SWIGGY/8841" })!;
    expect(fromMerchant.confidence).toBeGreaterThan(fromDescription.confidence);
    expect(fromDescription.reason).toBe('description contains "swiggy"');
  });

  it("measures quality: right when it speaks, and how often it speaks", () => {
    const answers = LABELED_EXAMPLES.map((e) => ({
      expected: e.expected,
      got: suggestCategory(e.input)?.categoryName ?? null,
    }));
    const suggested = answers.filter((a) => a.got !== null);
    const labeled = answers.filter((a) => a.expected !== null);
    const precision = suggested.filter((a) => a.got === a.expected).length / suggested.length;
    const coverage = labeled.filter((a) => a.got !== null).length / labeled.length;
    expect(precision).toBe(1);
    expect(coverage).toBe(1);
  });
});
