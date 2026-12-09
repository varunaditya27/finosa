import { compareWithStatement } from "./reconciliation";

describe("compareWithStatement", () => {
  it("says the records match when both balances are the same", () => {
    expect(compareWithStatement(1825000n, 1825000n)).toEqual({ matches: true, message: "FinOSA matches the statement." });
  });

  it("says how much more FinOSA shows when it is higher", () => {
    expect(compareWithStatement(1829000n, 1825000n)).toEqual({ matches: false, message: "FinOSA shows ₹40.00 more than the statement." });
  });

  it("says how much less FinOSA shows when it is lower", () => {
    expect(compareWithStatement(1824950n, 1825000n)).toEqual({ matches: false, message: "FinOSA shows ₹0.50 less than the statement." });
  });

  it("works when FinOSA's balance is below zero", () => {
    expect(compareWithStatement(-500n, 1000n).message).toBe("FinOSA shows ₹15.00 less than the statement.");
  });
});
