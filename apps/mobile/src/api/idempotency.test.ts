import { createKeyKeeper } from "./idempotency";

const counter = () => {
  let n = 0;
  return () => `key-${++n}`;
};

describe("createKeyKeeper", () => {
  it("gives the same key when the same body is sent again, as in a retry", () => {
    const keeper = createKeyKeeper(counter());
    const first = keeper.keyFor({ amountMinor: "5000", kind: "expense" });
    expect(keeper.keyFor({ amountMinor: "5000", kind: "expense" })).toBe(first);
  });

  it("gives a new key when anything in the body changed", () => {
    const keeper = createKeyKeeper(counter());
    const first = keeper.keyFor({ amountMinor: "5000" });
    expect(keeper.keyFor({ amountMinor: "6000" })).not.toBe(first);
  });

  it("does not reuse an older key when the body changes back", () => {
    const keeper = createKeyKeeper(counter());
    const a = keeper.keyFor({ amountMinor: "5000" });
    keeper.keyFor({ amountMinor: "6000" });
    expect(keeper.keyFor({ amountMinor: "5000" })).not.toBe(a);
  });
});
