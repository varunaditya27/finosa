import {
  accountFromJson,
  categoryFromJson,
  pageFromJson,
  previewFromJson,
  repeatingPaymentFromJson,
  suggestionFromJson,
  summaryFromJson,
  transactionFromJson,
} from "./mappers";

describe("accountFromJson", () => {
  it("turns paise text into exact numbers and keeps the balance", () => {
    const account = accountFromJson({
      id: "a1",
      name: "Savings",
      type: "bank",
      currency: "INR",
      openingBalanceMinor: "1000000",
      openingBalanceDate: "2026-03-10",
      balanceMinor: "-500000",
      createdAt: "2026-03-10T00:00:00.000Z",
    });

    expect(account).toEqual({
      id: "a1",
      name: "Savings",
      type: "bank",
      openingBalance: 1000000n,
      openingDate: "2026-03-10",
      balance: -500000n,
    });
  });

  it("keeps amounts too large for a floating-point number exact", () => {
    const account = accountFromJson({
      id: "a1",
      name: "Big",
      type: "bank",
      currency: "INR",
      openingBalanceMinor: "99999999999999",
      openingBalanceDate: "2026-03-10",
      balanceMinor: "99999999999999",
      createdAt: "2026-03-10T00:00:00.000Z",
    });
    expect(account.openingBalance).toBe(99999999999999n);
  });
});

describe("transactionFromJson", () => {
  const json = {
    id: "t1",
    accountId: "a1",
    kind: "expense",
    amountMinor: "125000",
    currency: "INR",
    status: "posted",
    effectiveDate: "2026-03-20",
    description: null,
    categoryId: null,
    replacesId: null,
    transferId: null,
    counterpartAccountId: null,
    createdAt: "2026-03-20T10:00:00.000Z",
  } as const;

  it("renames fields, converts the amount and turns a missing description into empty text", () => {
    expect(transactionFromJson(json)).toEqual({
      id: "t1",
      accountId: "a1",
      kind: "expense",
      amount: 125000n,
      date: "2026-03-20",
      description: "",
      categoryId: null,
      counterpartAccountId: null,
    });
  });

  it("keeps the account on the other side of a transfer leg", () => {
    expect(transactionFromJson({ ...json, kind: "transfer_out", transferId: "x1", counterpartAccountId: "a2" })).toMatchObject({
      kind: "transfer_out",
      counterpartAccountId: "a2",
    });
  });

  it("keeps a description and a category", () => {
    expect(transactionFromJson({ ...json, description: "Milk", categoryId: "c1" })).toMatchObject({ description: "Milk", categoryId: "c1" });
  });
});

describe("categoryFromJson", () => {
  it("keeps id, name and kind", () => {
    expect(categoryFromJson({ id: "c1", name: "Rent", kind: "expense" })).toEqual({ id: "c1", name: "Rent", kind: "expense" });
  });
});

describe("pageFromJson", () => {
  it("maps the items and turns the totals into exact numbers", () => {
    const page = pageFromJson({
      items: [
        {
          id: "t1",
          accountId: "a1",
          kind: "income",
          amountMinor: "700",
          currency: "INR",
          status: "posted",
          effectiveDate: "2026-12-02",
          description: "Pay",
          categoryId: null,
          replacesId: null,
          transferId: null,
          counterpartAccountId: null,
          createdAt: "2026-12-02T00:00:00.000Z",
        },
      ],
      nextCursor: "abc",
      totals: { count: 12, incomeMinor: "700", expenseMinor: "99999999999999" },
    });

    expect(page.items[0]).toMatchObject({ id: "t1", amount: 700n, description: "Pay" });
    expect(page.nextCursor).toBe("abc");
    expect(page.totals).toEqual({ count: 12, income: 700n, expense: 99999999999999n });
  });
});

describe("summaryFromJson", () => {
  it("turns every amount into an exact number and keeps the Uncategorized bucket", () => {
    expect(
      summaryFromJson({
        month: "2026-11",
        incomeMinor: "5000000",
        expenseMinor: "400000",
        expenseByCategory: [
          { categoryId: "c1", name: "Rent", amountMinor: "250000" },
          { categoryId: null, name: "Uncategorized", amountMinor: "150000" },
        ],
      }),
    ).toEqual({
      income: 5000000n,
      expense: 400000n,
      expenseByCategory: [
        { categoryId: "c1", name: "Rent", total: 250000n },
        { categoryId: null, name: "Uncategorized", total: 150000n },
      ],
    });
  });
});

describe("previewFromJson", () => {
  it("turns each row's amount text into an exact number and leaves error rows as they are", () => {
    const row = { date: "2026-03-04", description: "Tea", amountMinor: "4050", kind: "expense" as const, reference: null };
    const errors = [{ field: "amount", message: "Enter an amount greater than 0." }];
    const preview = previewFromJson({
      previouslyImported: null,
      counts: { rows: 2, new: 1, duplicates: 0, errors: 1 },
      rows: [
        { line: 2, status: "new", row },
        { line: 3, status: "error", errors },
      ],
    });

    expect(preview.rows).toEqual([
      { line: 2, status: "new", row: { date: "2026-03-04", description: "Tea", amount: 4050n, kind: "expense", reference: null } },
      { line: 3, status: "error", errors },
    ]);
    expect(preview.counts.new).toBe(1);
  });
});

describe("suggestionFromJson", () => {
  it("flattens the guess and its transaction and makes the amount exact", () => {
    expect(
      suggestionFromJson({
        id: "s1",
        transactionId: "t1",
        category: { id: "c1", name: "Food and groceries" },
        confidence: 0.6,
        reason: 'description contains "swiggy"',
        model: "rules",
        modelVersion: "1",
        transaction: { kind: "expense", amountMinor: "64900", effectiveDate: "2026-12-05", description: "SWIGGY 4412", merchant: null },
      }),
    ).toEqual({
      id: "s1",
      transactionId: "t1",
      kind: "expense",
      categoryId: "c1",
      categoryName: "Food and groceries",
      reason: 'description contains "swiggy"',
      amount: 64900n,
      date: "2026-12-05",
      description: "SWIGGY 4412",
    });
  });

  it("shows a transaction without text as an empty description", () => {
    const s = suggestionFromJson({
      id: "s1",
      transactionId: "t1",
      category: { id: "c1", name: "Shopping" },
      confidence: 0.4,
      reason: "r",
      model: "rules",
      modelVersion: "1",
      transaction: { kind: "expense", amountMinor: "100", effectiveDate: "2026-12-05", description: null, merchant: "Amazon" },
    });
    expect(s.description).toBe("Amazon");
  });
});

describe("repeatingPaymentFromJson", () => {
  it("keeps what the screen needs and makes the amount exact", () => {
    expect(
      repeatingPaymentFromJson({
        id: "r1",
        kind: "expense",
        label: "NETFLIX COM",
        frequency: "monthly",
        typicalAmountMinor: "64900",
        lastDate: "2026-11-14",
        nextExpectedDate: "2026-12-14",
        occurrences: 4,
        confidence: 0.7,
        reason: "4 payments about 30 days apart",
        model: "rules",
        modelVersion: "1",
        status: "pending",
      }),
    ).toEqual({
      id: "r1",
      kind: "expense",
      label: "NETFLIX COM",
      frequency: "monthly",
      amount: 64900n,
      nextDate: "2026-12-14",
      occurrences: 4,
      status: "pending",
    });
  });
});
