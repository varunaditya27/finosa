import { initialState, ledgerReducer } from "./ledger-reducer";

describe("ledgerReducer", () => {
  it("starts with no notice", () => {
    expect(initialState.notice).toBeNull();
  });

  it("shows a notice given by a screen", () => {
    expect(ledgerReducer(initialState, { type: "notify", message: 'Added account "Cash".' }).notice).toBe('Added account "Cash".');
  });

  it("returns the same state when there is no notice to dismiss", () => {
    expect(ledgerReducer(initialState, { type: "dismissNotice" })).toBe(initialState);
  });

  it("clears the notice when dismissed", () => {
    const shown = ledgerReducer(initialState, { type: "notify", message: "Saved." });
    expect(ledgerReducer(shown, { type: "dismissNotice" }).notice).toBeNull();
  });
});
