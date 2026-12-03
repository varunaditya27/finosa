import { accountFromJson, categoryFromJson, transactionFromJson } from "./mappers";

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
