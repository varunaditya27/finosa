export type SuggestInput = {
  kind: "income" | "expense";
  merchant: string | null;
  description: string | null;
};

export type CategorySuggestion = {
  categoryName: string;
  confidence: number;
  reason: string;
  model: string;
  modelVersion: string;
};

export type SuggestCategory = (input: SuggestInput) => CategorySuggestion | null;

const MODEL = "rules";
const MODEL_VERSION = "1";
const MERCHANT_CONFIDENCE = 0.9;
const DESCRIPTION_CONFIDENCE = 0.6;

const RULES: { categoryName: string; kind: SuggestInput["kind"]; keywords: string[] }[] = [
  { categoryName: "Food and groceries", kind: "expense", keywords: ["swiggy", "zomato", "bigbasket", "blinkit", "zepto", "dmart", "d mart", "uber eats"] },
  { categoryName: "Transport", kind: "expense", keywords: ["uber", "ola", "rapido", "irctc", "bmtc", "metro"] },
  { categoryName: "Rent", kind: "expense", keywords: ["rent", "landlord"] },
  { categoryName: "Bills and utilities", kind: "expense", keywords: ["airtel", "jio", "bescom", "electricity", "broadband"] },
  { categoryName: "Shopping", kind: "expense", keywords: ["amazon", "flipkart", "myntra"] },
  { categoryName: "Health", kind: "expense", keywords: ["apollo", "pharmacy", "1mg", "practo"] },
  { categoryName: "Salary", kind: "income", keywords: ["salary", "payroll"] },
  { categoryName: "Other income", kind: "income", keywords: ["interest", "cashback"] },
];

// shortcut: whole words only, so glued text such as "SWIGGYBLR" is missed; revisit when the learned model arrives.
const words = (text: string): string => ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;

/** The longest matching keyword wins, so "uber eats" beats "uber". */
function bestMatch(text: string, kind: SuggestInput["kind"]): { categoryName: string; keyword: string } | null {
  const haystack = words(text);
  let best: { categoryName: string; keyword: string } | null = null;
  for (const rule of RULES) {
    if (rule.kind !== kind) continue;
    for (const keyword of rule.keywords) {
      if (haystack.includes(` ${keyword} `) && keyword.length > (best?.keyword.length ?? 0)) {
        best = { categoryName: rule.categoryName, keyword };
      }
    }
  }
  return best;
}

export const suggestCategory: SuggestCategory = ({ kind, merchant, description }) => {
  const fields = [
    { name: "merchant", text: merchant, confidence: MERCHANT_CONFIDENCE },
    { name: "description", text: description, confidence: DESCRIPTION_CONFIDENCE },
  ];
  for (const field of fields) {
    const match = field.text ? bestMatch(field.text, kind) : null;
    if (match) {
      return {
        categoryName: match.categoryName,
        confidence: field.confidence,
        reason: `${field.name} contains "${match.keyword}"`,
        model: MODEL,
        modelVersion: MODEL_VERSION,
      };
    }
  }
  return null;
};
