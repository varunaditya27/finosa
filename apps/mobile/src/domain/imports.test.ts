import { defaultKeptLines, duplicateReason, fileSizeError, importSummary, toggleLine, type PreviewRow } from "./imports";

const row = { date: "2026-03-04", description: "Tea", amount: 4000n, kind: "expense" as const, reference: null };
const rows: PreviewRow[] = [
  { line: 2, status: "new", row },
  { line: 3, status: "duplicate", row, duplicate: { method: "same_details", confidence: "medium", matchesTransactionId: "t1" } },
  { line: 4, status: "error", errors: [{ field: "amount", message: "Enter an amount greater than 0." }] },
  { line: 5, status: "new", row },
];

describe("defaultKeptLines", () => {
  it("ticks new rows only, so a possible repeat is never imported by accident", () => {
    expect(defaultKeptLines(rows)).toEqual([2, 5]);
  });
});

describe("toggleLine", () => {
  it("adds a line that is not kept and keeps the list in file order", () => {
    expect(toggleLine([2, 5], 3)).toEqual([2, 3, 5]);
  });

  it("removes a line that is kept", () => {
    expect(toggleLine([2, 3, 5], 3)).toEqual([2, 5]);
  });
});

describe("duplicateReason", () => {
  it("says a row looks like one the person already has, for a match in their records", () => {
    const reference = { method: "reference", confidence: "high", matchesTransactionId: "t1" } as const;
    const details = { method: "same_details", confidence: "medium", matchesTransactionId: "t1" } as const;
    expect(duplicateReason(reference)).toBe("Looks like one you already have");
    expect(duplicateReason(details)).toBe("Looks like one you already have");
  });

  it("points at the earlier line for a repeat inside the file", () => {
    expect(duplicateReason({ method: "same_in_file", confidence: "low", matchesLine: 2 })).toBe("Same as line 2 in this file");
  });
});

describe("fileSizeError", () => {
  it("accepts a file up to 1 MB and a file whose size is unknown", () => {
    expect(fileSizeError(1024 * 1024)).toBeNull();
    expect(fileSizeError(undefined)).toBeNull();
  });

  it("refuses a file over 1 MB", () => {
    expect(fileSizeError(1024 * 1024 + 1)).toBe("This file is larger than 1 MB. Split it into smaller files.");
  });
});

describe("importSummary", () => {
  const batch = { importedCount: 38, skippedCount: 1, duplicateCount: 1, failedCount: 2 };

  it("counts rows left out as one number, new or flagged", () => {
    expect(importSummary(batch)).toBe("38 imported, 2 left out, 2 had errors");
  });

  it("leaves out the parts that are zero", () => {
    expect(importSummary({ importedCount: 3, skippedCount: 0, duplicateCount: 0, failedCount: 0 })).toBe("3 imported");
  });
});
