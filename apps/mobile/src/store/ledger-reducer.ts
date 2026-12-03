export type LedgerState = { notice: string | null };

export type LedgerAction = { type: "notify"; message: string } | { type: "dismissNotice" };

export const initialState: LedgerState = { notice: null };

export function ledgerReducer(state: LedgerState, action: LedgerAction): LedgerState {
  switch (action.type) {
    case "notify":
      return { notice: action.message };
    case "dismissNotice":
      return state.notice === null ? state : { notice: null };
  }
}
