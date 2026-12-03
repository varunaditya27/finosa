import { transactionListQuery } from "./transaction-query";

describe("transactionListQuery", () => {
  it("asks for one page with no filters", () => {
    expect(transactionListQuery({}, null)).toBe("?limit=50");
  });

  it("turns a month into a first and last day", () => {
    expect(transactionListQuery({ month: "2026-11" }, null)).toBe("?limit=50&from=2026-11-01&to=2026-11-30");
  });

  it("filters on a category id", () => {
    expect(transactionListQuery({ category: "c-1" }, null)).toBe("?limit=50&categoryId=c-1");
  });

  it("asks for uncategorized transactions with the special category value", () => {
    expect(transactionListQuery({ category: "none" }, null)).toBe("?limit=50&uncategorized=true");
  });

  it("adds the cursor, encoded, for the next page", () => {
    expect(transactionListQuery({}, "a+b/c=")).toBe("?limit=50&cursor=a%2Bb%2Fc%3D");
  });
});
