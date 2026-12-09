import { describe, expect, it } from "vitest";
import { HttpError } from "../../infrastructure/http/http-error.ts";
import { MAX_IMPORT_ROWS, readCsv } from "./imports.csv.ts";

const HEADER = "date,description,amount,direction";
const csv = (...lines: string[]) => lines.join("\n");

function fileError(text: string) {
  try {
    readCsv(text);
  } catch (error) {
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).status).toBe(422);
    return (error as HttpError).extensions.errors as { path: string; message: string }[];
  }
  throw new Error("expected the file to be rejected");
}

describe("readCsv: good rows", () => {
  it("reads a row in either date style and any direction case", () => {
    const rows = readCsv(csv(HEADER, "2026-03-04,Tea,40.50,expense", "04/03/2026,Salary,50000,INCOME"));
    expect(rows).toEqual([
      { line: 2, row: { date: "2026-03-04", description: "Tea", amountMinor: 4050n, kind: "expense", reference: null } },
      { line: 3, row: { date: "2026-03-04", description: "Salary", amountMinor: 5000000n, kind: "income", reference: null } },
    ]);
  });

  it("accepts headers in any case and order, and an optional reference", () => {
    const rows = readCsv(csv("Direction,REFERENCE,Amount,Date,Description", "expense,UTR1,10,2026-01-02,Bus"));
    expect(rows[0]).toMatchObject({ row: { reference: "UTR1", description: "Bus", amountMinor: 1000n } });
  });

  it("treats an empty reference cell as no reference", () => {
    const rows = readCsv(csv(`${HEADER},reference`, "2026-01-02,Bus,10,expense,"));
    expect(rows[0]).toMatchObject({ row: { reference: null } });
  });

  it("copes with a byte order mark, Windows line endings, blank lines and a quoted comma", () => {
    const text = `﻿${HEADER}\r\n\r\n2026-01-02,"Tea, milk",10,expense\r\n`;
    expect(readCsv(text)).toEqual([
      { line: 3, row: { date: "2026-01-02", description: "Tea, milk", amountMinor: 1000n, kind: "expense", reference: null } },
    ]);
  });

  it("trims spaces around values", () => {
    const rows = readCsv(csv(HEADER, " 2026-01-02 , Tea , 10 , expense "));
    expect(rows[0]).toMatchObject({ row: { description: "Tea", amountMinor: 1000n } });
  });

  it("keeps identical rows as separate rows", () => {
    const rows = readCsv(csv(HEADER, "2026-01-02,Tea,40,expense", "2026-01-02,Tea,40,expense"));
    expect(rows).toHaveLength(2);
  });

  it("accepts exactly the maximum number of rows", () => {
    const lines = Array.from({ length: MAX_IMPORT_ROWS }, () => "2026-01-02,Tea,40,expense");
    expect(readCsv(csv(HEADER, ...lines))).toHaveLength(MAX_IMPORT_ROWS);
  });
});

describe("readCsv: bad rows", () => {
  const errorsOf = (row: string) => {
    const [result] = readCsv(csv(HEADER, row));
    return "errors" in result! ? result.errors.map((e) => e.field) : [];
  };

  it.each(["2026-02-30", "31/02/2026", "4/3/2026", "2026-3-4", "03-04-2026", "2026/03/04", "yesterday", ""])(
    "rejects the date %j",
    (date) => {
      expect(errorsOf(`${date},Tea,40,expense`)).toEqual(["date"]);
    },
  );

  it("accepts a real leap day and rejects a fake one", () => {
    expect(errorsOf("29/02/2028,Tea,40,expense")).toEqual([]);
    expect(errorsOf("29/02/2027,Tea,40,expense")).toEqual(["date"]);
  });

  it.each(["0", "-5", "1,250", "₹40", "40.123", "abc", ""])("rejects the amount %j", (amount) => {
    expect(errorsOf(`2026-01-02,Tea,${JSON.stringify(amount)},expense`)).toEqual(["amount"]);
  });

  it.each(["debit", "credit", ""])("rejects the direction %j", (direction) => {
    expect(errorsOf(`2026-01-02,Tea,40,${direction}`)).toEqual(["direction"]);
  });

  it("rejects an empty description and one over 200 characters", () => {
    expect(errorsOf("2026-01-02,,40,expense")).toEqual(["description"]);
    expect(errorsOf(`2026-01-02,${"x".repeat(201)},40,expense`)).toEqual(["description"]);
    expect(errorsOf(`2026-01-02,${"x".repeat(200)},40,expense`)).toEqual([]);
  });

  it("collects every problem in a row", () => {
    expect(errorsOf("nope,,0,sideways")).toEqual(["date", "description", "amount", "direction"]);
  });

  it("flags a row with the wrong number of fields", () => {
    expect(errorsOf("2026-01-02,Tea")).toEqual(["row"]);
    expect(errorsOf("2026-01-02,Tea,40,expense,extra")).toEqual(["row"]);
  });

  it("keeps good rows next to bad ones, with spreadsheet line numbers", () => {
    const rows = readCsv(csv(HEADER, "2026-01-02,Tea,40,expense", "bad,Tea,40,expense", "2026-01-04,Bus,10,expense"));
    expect(rows.map((r) => ("errors" in r ? `${r.line}:bad` : `${r.line}:ok`))).toEqual(["2:ok", "3:bad", "4:ok"]);
  });
});

describe("readCsv: whole-file problems", () => {
  it.each([["an empty file", ""], ["only blank lines", "\n\n"], ["a header and no rows", HEADER]])("rejects %s", (_, text) => {
    expect(fileError(text)[0]!.path).toBe("file");
  });

  it("rejects a missing required column and names it", () => {
    const errors = fileError(csv("date,description,amount", "2026-01-02,Tea,40"));
    expect(errors[0]!.message).toContain("direction");
  });

  it("rejects a repeated column name", () => {
    const errors = fileError(csv("date,date,amount,direction,description", "2026-01-02,2026-01-03,40,expense,Tea"));
    expect(errors[0]!.message).toContain("date");
  });

  it("rejects a quote that is never closed", () => {
    expect(fileError(csv(HEADER, '2026-01-02,"Tea,40,expense'))[0]!.path).toBe("file");
  });

  it("rejects more than the maximum number of rows", () => {
    const lines = Array.from({ length: MAX_IMPORT_ROWS + 1 }, () => "2026-01-02,Tea,40,expense");
    expect(fileError(csv(HEADER, ...lines))[0]!.message).toContain(String(MAX_IMPORT_ROWS));
  });
});
