import type { SuggestInput } from "./suggestions.rules.ts";

export type LabeledExample = { input: SuggestInput; expected: string | null };

const expense = (merchant: string | null, description: string | null = null): SuggestInput => ({
  kind: "expense",
  merchant,
  description,
});
const income = (merchant: string | null, description: string | null = null): SuggestInput => ({
  kind: "income",
  merchant,
  description,
});

// Made-up transactions with the right category attached. A score on these flatters the rules, because the same
// person wrote both (doc 07, section 5). Quote it only with that caveat.
export const LABELED_EXAMPLES: LabeledExample[] = [
  { input: expense("SWIGGY BLR 4821"), expected: "Food and groceries" },
  { input: expense("ZOMATO ORDER 99120"), expected: "Food and groceries" },
  { input: expense("BigBasket", "UPI/BIGBASKET/3321"), expected: "Food and groceries" },
  { input: expense("BLINKIT"), expected: "Food and groceries" },
  { input: expense("ZEPTO MUMBAI"), expected: "Food and groceries" },
  { input: expense("D MART POWAI"), expected: "Food and groceries" },
  { input: expense("UBER EATS"), expected: "Food and groceries" },
  { input: expense(null, "UPI/SWIGGY/8841/dinner"), expected: "Food and groceries" },
  { input: expense("UBER INDIA 7731"), expected: "Transport" },
  { input: expense("OLA CABS"), expected: "Transport" },
  { input: expense("RAPIDO"), expected: "Transport" },
  { input: expense("IRCTC E-TICKET"), expected: "Transport" },
  { input: expense("BMTC BUS PASS"), expected: "Transport" },
  { input: expense("Landlord Mr Rao", "Rent for December"), expected: "Rent" },
  { input: expense(null, "HOUSE RENT DEC"), expected: "Rent" },
  { input: expense("AIRTEL POSTPAID"), expected: "Bills and utilities" },
  { input: expense("JIO RECHARGE"), expected: "Bills and utilities" },
  { input: expense("BESCOM ELECTRICITY"), expected: "Bills and utilities" },
  { input: expense("ACT BROADBAND"), expected: "Bills and utilities" },
  { input: expense("AMAZON PAY 2231"), expected: "Shopping" },
  { input: expense("FLIPKART"), expected: "Shopping" },
  { input: expense("MYNTRA DESIGNS"), expected: "Shopping" },
  { input: expense("APOLLO PHARMACY"), expected: "Health" },
  { input: expense("1MG ORDER"), expected: "Health" },
  { input: expense("PRACTO CONSULT"), expected: "Health" },
  { input: income("ACME PAYROLL", "SALARY DEC"), expected: "Salary" },
  { input: income(null, "SALARY CREDIT"), expected: "Salary" },
  { input: income("HDFC BANK", "INTEREST CREDIT"), expected: "Other income" },
  { input: income("PAYTM", "CASHBACK"), expected: "Other income" },
  // Text the rules do not know: no suggestion is the right answer.
  { input: expense("RAMESH KUMAR"), expected: null },
  { input: expense(null, "UPI/9920/misc"), expected: null },
  { input: expense(null), expected: null },
  // A whole-word match, so "ola" inside "COCA COLA" is not a cab ride.
  { input: expense("COCA COLA DEPOT"), expected: null },
  // The suggested category must fit the kind: SALARY on an expense is not a Salary category.
  { input: expense("SALARY ADVANCE REPAYMENT"), expected: null },
];
