import { isTransfer, transferLabel } from "./transfers";

const names = { a1: "Savings", a2: "Wallet" };
const leg = (kind: "transfer_in" | "transfer_out", accountId: string, counterpartAccountId: string | null) => ({
  kind,
  accountId,
  counterpartAccountId,
});

describe("transferLabel", () => {
  it("reads from the sending account to the receiving one, whichever leg it is", () => {
    expect(transferLabel(leg("transfer_out", "a1", "a2"), names)).toBe("Savings → Wallet");
    expect(transferLabel(leg("transfer_in", "a2", "a1"), names)).toBe("Savings → Wallet");
  });

  it("names an account it does not know", () => {
    expect(transferLabel(leg("transfer_out", "a1", "zz"), names)).toBe("Savings → Unknown account");
  });
});

describe("isTransfer", () => {
  it("is true for both legs and false for income and expense", () => {
    expect(isTransfer("transfer_in")).toBe(true);
    expect(isTransfer("transfer_out")).toBe(true);
    expect(isTransfer("income")).toBe(false);
    expect(isTransfer("expense")).toBe(false);
  });
});
