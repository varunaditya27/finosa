import { addMonths, monthRange, formatDay, formatMonth, isValidDate, monthOf, parseLocalDate, todayString } from "./dates";

describe("isValidDate", () => {
  it.each([
    ["2026-11-07", true],
    ["2024-02-29", true],
    ["2026-02-29", false],
    ["2026-13-01", false],
    ["2026-04-31", false],
    ["26-1-1", false],
    ["", false],
  ])("%s -> %s", (value, expected) => {
    expect(isValidDate(value)).toBe(expected);
  });
});

describe("month helpers", () => {
  it("takes the month from a calendar date with no time-zone conversion", () => {
    expect(monthOf("2026-11-30")).toBe("2026-11");
  });

  it("moves across year boundaries", () => {
    expect(addMonths("2026-01", -1)).toBe("2025-12");
    expect(addMonths("2026-12", 1)).toBe("2027-01");
  });

  it("writes the month in words", () => {
    expect(formatMonth("2026-11")).toBe("November 2026");
  });
});

describe("formatDay", () => {
  it("writes a short readable date", () => {
    expect(formatDay("2026-11-07")).toBe("7 Nov 2026");
  });
});

describe("todayString", () => {
  it("uses the local calendar date", () => {
    expect(todayString(new Date(2026, 10, 7, 23, 59))).toBe("2026-11-07");
  });
});

describe("monthRange", () => {
  it.each([
    ["2026-11", "2026-11-01", "2026-11-30"],
    ["2026-12", "2026-12-01", "2026-12-31"],
    ["2028-02", "2028-02-01", "2028-02-29"],
    ["2026-02", "2026-02-01", "2026-02-28"],
  ])("covers %s from the first to the last day", (month, from, to) => {
    expect(monthRange(month)).toEqual({ from, to });
  });
});

describe("parseLocalDate", () => {
  it.each(["2026-12-31", "2026-01-01", "2028-02-29", "2026-03-29"])("round-trips %s through todayString", (date) => {
    expect(todayString(parseLocalDate(date))).toBe(date);
  });

  it("is midnight on that day in the local calendar", () => {
    const date = parseLocalDate("2026-11-07");
    expect([date.getFullYear(), date.getMonth(), date.getDate(), date.getHours()]).toEqual([2026, 10, 7, 0]);
  });
});
