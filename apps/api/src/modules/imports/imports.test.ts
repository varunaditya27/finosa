import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../app.ts";
import { createPrismaClient } from "../../infrastructure/database/client.ts";
import { DEV_USER_ID, seedDatabase } from "../../infrastructure/database/seed.ts";
import { startServer } from "../../testing/start-server.ts";
import { apiFetch, signInDevUser } from "../../testing/api-fetch.ts";
import { createTestLogger } from "../../testing/test-logger.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || new URL(url).pathname !== "/finosa_test") {
  throw new Error("TEST_DATABASE_URL must point at the finosa_test database");
}

const db = createPrismaClient(url);
let server: Awaited<ReturnType<typeof startServer>>;
let accountId: string;

beforeAll(async () => {
  await db.$connect();
  server = await startServer(createApp({ logger: createTestLogger().logger, db }));
});
beforeEach(async () => {
  await db.$executeRaw`TRUNCATE users CASCADE`;
  await seedDatabase(db);
  await signInDevUser(db);
  accountId = (await newAccount(DEV_USER_ID)).id;
});
afterAll(async () => {
  await server.close();
  await db.$disconnect();
});

type Duplicate = { method: string; confidence: string; matchesTransactionId?: string; matchesLine?: number };
type PreviewRow = {
  line: number;
  status: "new" | "duplicate" | "error";
  row?: { date: string; description: string; amountMinor: string; kind: string; reference: string | null };
  duplicate?: Duplicate;
  errors?: { field: string; message: string }[];
};
type Preview = {
  fileChecksum: string;
  previouslyImported: { importedAt: string } | null;
  counts: { rows: number; new: number; duplicates: number; errors: number };
  rows: PreviewRow[];
};

const HEADER = "date,description,amount,direction,reference";
const csv = (...lines: string[]) => [HEADER, ...lines].join("\n");
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

function newAccount(userId: string) {
  return db.account.create({
    data: { userId, name: "Main", type: "bank", openingBalanceMinor: 0n, openingBalanceDate: new Date("2026-01-01") },
  });
}

function preview(body: unknown) {
  return apiFetch(`${server.baseUrl}/api/v1/imports/preview`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function previewOk(text: string, forAccount = accountId) {
  const res = await preview({ accountId: forAccount, csv: text });
  expect(res.status).toBe(200);
  return (await res.json()) as Preview;
}

function existing(
  fields: {
    date?: string;
    amount?: bigint;
    kind?: "income" | "expense";
    description?: string;
    reference?: string;
    status?: "posted" | "voided";
    accountId?: string;
  } = {},
) {
  return db.transaction.create({
    data: {
      userId: DEV_USER_ID,
      accountId: fields.accountId ?? accountId,
      kind: fields.kind ?? "expense",
      amountMinor: fields.amount ?? 4000n,
      effectiveDate: new Date(fields.date ?? "2026-03-04"),
      description: fields.description ?? "Tea Stall",
      status: fields.status ?? "posted",
      origin: fields.reference ? "csv" : "manual",
      sourceReference: fields.reference,
    },
  });
}

describe("POST /api/v1/imports/preview: reading the file", () => {
  it("answers new for every row of a clean file, and saves nothing", async () => {
    const text = csv("2026-03-04,Tea Stall,40.50,expense,", "05/03/2026,Salary,50000,income,UTR9");
    const body = await previewOk(text);
    expect(body.fileChecksum).toBe(sha256(text));
    expect(body.previouslyImported).toBeNull();
    expect(body.counts).toEqual({ rows: 2, new: 2, duplicates: 0, errors: 0 });
    expect(body.rows[0]).toEqual({
      line: 2,
      status: "new",
      row: { date: "2026-03-04", description: "Tea Stall", amountMinor: "4050", kind: "expense", reference: null },
    });
    expect(body.rows[1]!.row).toMatchObject({ date: "2026-03-05", amountMinor: "5000000", reference: "UTR9" });
    expect(await db.transaction.count()).toBe(0);
    expect(await db.importBatch.count()).toBe(0);
  });

  it("reports bad rows next to good ones", async () => {
    const body = await previewOk(csv("2026-03-04,Tea,40,expense,", "nope,Bus,0,sideways,", "2026-03-06,Bus,10,expense,"));
    expect(body.counts).toEqual({ rows: 3, new: 2, duplicates: 0, errors: 1 });
    expect(body.rows.map((r) => r.status)).toEqual(["new", "error", "new"]);
    expect(body.rows[1]!.errors!.map((e) => e.field)).toEqual(["date", "amount", "direction"]);
  });
});

describe("POST /api/v1/imports/preview: duplicates", () => {
  it("flags a row whose reference was imported before, as high confidence", async () => {
    const old = await existing({ reference: "UTR1", date: "2026-01-01", amount: 999n, description: "Other" });
    const body = await previewOk(csv("2026-03-04,Tea Stall,40,expense,UTR1"));
    expect(body.rows[0]).toMatchObject({
      status: "duplicate",
      duplicate: { method: "reference", confidence: "high", matchesTransactionId: old.id },
    });
    expect(body.counts).toMatchObject({ new: 0, duplicates: 1 });
  });

  it("flags a row with the same details as an existing transaction, as medium confidence", async () => {
    const old = await existing();
    const body = await previewOk(csv("04/03/2026,  tea   STALL ,40,Expense,"));
    expect(body.rows[0]).toMatchObject({
      status: "duplicate",
      duplicate: { method: "same_details", confidence: "medium", matchesTransactionId: old.id },
    });
  });

  it("names the strongest signal when two apply", async () => {
    await existing({ reference: "UTR1" });
    const body = await previewOk(csv("2026-03-04,Tea Stall,40,expense,UTR1"));
    expect(body.rows[0]!.duplicate!.method).toBe("reference");
  });

  it.each([
    ["a different amount", { amount: 4100n }],
    ["a different direction", { kind: "income" as const }],
    ["a different day", { date: "2026-03-05" }],
    ["a different description", { description: "Bus" }],
    ["a voided transaction", { status: "voided" as const }],
    ["a voided transaction with the same reference", { status: "voided" as const, reference: "UTR1" }],
  ])("does not flag a row that only resembles %s", async (_, fields) => {
    await existing(fields);
    const body = await previewOk(csv("2026-03-04,Tea Stall,40,expense,UTR1"));
    expect(body.rows[0]!.status).toBe("new");
  });

  it("does not match a transaction in another account", async () => {
    const other = await newAccount(DEV_USER_ID);
    await existing({ accountId: other.id });
    expect((await previewOk(csv("2026-03-04,Tea Stall,40,expense,"))).rows[0]!.status).toBe("new");
  });

  it("flags a repeat inside the file as low confidence and points at the first one", async () => {
    const body = await previewOk(
      csv("2026-03-04,Tea,40,expense,", "2026-03-04,Tea,40,expense,", "2026-03-04,Tea,40,expense,"),
    );
    expect(body.rows.map((r) => r.status)).toEqual(["new", "duplicate", "duplicate"]);
    expect(body.rows[1]!.duplicate).toEqual({ method: "same_in_file", confidence: "low", matchesLine: 2 });
    expect(body.rows[2]!.duplicate).toEqual({ method: "same_in_file", confidence: "low", matchesLine: 2 });
  });

  it("does not compare a bad row with anything", async () => {
    const body = await previewOk(csv("2026-03-04,Tea,40,expense,", "2026-03-04,Tea,-40,expense,"));
    expect(body.rows.map((r) => r.status)).toEqual(["new", "error"]);
  });
});

describe("POST /api/v1/imports/preview: a file seen before", () => {
  const text = csv("2026-03-04,Tea,40,expense,");
  const earlierBatch = (forAccount: string) =>
    db.importBatch.create({
      data: {
        userId: DEV_USER_ID,
        accountId: forAccount,
        fileChecksum: sha256(text),
        rowCount: 1,
        importedCount: 1,
        skippedCount: 0,
        duplicateCount: 0,
        failedCount: 0,
        idempotencyKey: "earlier",
      },
    });

  it("says when the same file was imported into this account", async () => {
    const batch = await earlierBatch(accountId);
    const body = await previewOk(text);
    expect(body.previouslyImported).toEqual({ importedAt: batch.createdAt.toISOString() });
  });

  it("ignores a batch of the same file in another account", async () => {
    await earlierBatch((await newAccount(DEV_USER_ID)).id);
    expect((await previewOk(text)).previouslyImported).toBeNull();
  });
});

describe("POST /api/v1/imports/preview: refusals", () => {
  const errorPaths = async (res: Response) => ((await res.json()) as { errors: { path: string }[] }).errors.map((e) => e.path);

  it("refuses an account that is missing or belongs to someone else, the same way", async () => {
    const stranger = await db.user.create({ data: {} });
    const theirs = await newAccount(stranger.id);
    const foreign = await preview({ accountId: theirs.id, csv: csv("2026-03-04,Tea,40,expense,") });
    const missing = await preview({ accountId: "00000000-0000-7000-8000-0000000000aa", csv: csv("2026-03-04,Tea,40,expense,") });
    expect(foreign.status).toBe(422);
    expect(missing.status).toBe(422);
    const errorsOf = async (res: Response) => ((await res.json()) as { errors: unknown }).errors;
    expect(await errorsOf(foreign)).toEqual(await errorsOf(missing));
  });

  it.each([
    ["an unknown field", { accountId: "x", csv: "a", currency: "USD" }],
    ["no csv", { accountId: "x" }],
    ["a csv that is not text", { accountId: "x", csv: 5 }],
    ["an account id that is not an id", { accountId: "nope", csv: "a" }],
  ])("refuses a body with %s", async (_, body) => {
    expect((await preview(body)).status).toBe(422);
  });

  it("refuses a file with a missing column and says so", async () => {
    const res = await preview({ accountId, csv: "date,description,amount\n2026-03-04,Tea,40" });
    expect(res.status).toBe(422);
    expect(await errorPaths(res)).toEqual(["file"]);
  });

  it("refuses a file over 1 MB with a message, not a too-large error", async () => {
    const res = await preview({ accountId, csv: "x".repeat(1024 * 1024 + 1) });
    expect(res.status).toBe(422);
    expect(await errorPaths(res)).toEqual(["file"]);
  });

  it("refuses a request body over 2 MB", async () => {
    const res = await preview({ accountId, csv: "x".repeat(2 * 1024 * 1024 + 10) });
    expect(res.status).toBe(413);
  });

  it("refuses a body that is not JSON", async () => {
    const res = await apiFetch(`${server.baseUrl}/api/v1/imports/preview`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not json",
    });
    expect(res.status).toBe(400);
  });
});

type Batch = {
  id: string;
  accountId: string;
  fileChecksum: string;
  rowCount: number;
  importedCount: number;
  skippedCount: number;
  duplicateCount: number;
  failedCount: number;
  createdAt: string;
};

let keyCounter = 0;
function commit(body: unknown, key: string | null = `key-${++keyCounter}`) {
  return apiFetch(`${server.baseUrl}/api/v1/imports/commit`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(key ? { "idempotency-key": key } : {}) },
    body: JSON.stringify(body),
  });
}

async function commitOk(text: string, keepLines: number[], key?: string) {
  const res = await commit({ accountId, csv: text, keepLines }, key);
  expect(res.status).toBe(201);
  return (await res.json()) as Batch;
}

describe("POST /api/v1/imports/commit: saving", () => {
  it("saves only the chosen rows, marked as imported, and records the batch", async () => {
    const text = csv("2026-03-04,Tea Stall,40.50,expense,", "05/03/2026,Salary,50000,income,UTR9", "2026-03-06,Bus,10,expense,");
    const batch = await commitOk(text, [2, 3]);
    expect(batch).toMatchObject({
      accountId,
      fileChecksum: sha256(text),
      rowCount: 3,
      importedCount: 2,
      skippedCount: 1,
      duplicateCount: 0,
      failedCount: 0,
    });

    const saved = await db.transaction.findMany({ orderBy: { sourceRow: "asc" } });
    expect(saved).toHaveLength(2);
    expect(saved[0]).toMatchObject({
      userId: DEV_USER_ID,
      accountId,
      kind: "expense",
      amountMinor: 4050n,
      description: "Tea Stall",
      categoryId: null,
      status: "posted",
      origin: "csv",
      importBatchId: batch.id,
      sourceReference: null,
      sourceRow: 2,
    });
    expect(saved[0]!.effectiveDate.toISOString().slice(0, 10)).toBe("2026-03-04");
    expect(saved[1]).toMatchObject({ kind: "income", amountMinor: 5000000n, sourceReference: "UTR9", sourceRow: 3 });
  });

  it("counts every row of the file in exactly one place", async () => {
    await existing({ description: "Tea Stall" });
    const text = csv(
      "2026-03-04,Tea Stall,40,expense,",
      "2026-03-05,Bus,10,expense,",
      "2026-03-06,Lunch,90,expense,",
      "bad,Row,0,sideways,",
    );
    const batch = await commitOk(text, [3]);
    expect(batch).toMatchObject({ rowCount: 4, importedCount: 1, skippedCount: 1, duplicateCount: 1, failedCount: 1 });
  });

  it("lets a flagged duplicate be kept on purpose", async () => {
    await existing();
    const batch = await commitOk(csv("2026-03-04,Tea Stall,40,expense,"), [2]);
    expect(batch).toMatchObject({ importedCount: 1, duplicateCount: 0 });
    expect(await db.transaction.count()).toBe(2);
  });

  it("makes a second import of the same file show up as all duplicates", async () => {
    const text = csv("2026-03-04,Tea,40,expense,UTR1", "2026-03-05,Bus,10,expense,");
    await commitOk(text, [2, 3]);
    const again = await previewOk(text);
    expect(again.counts).toMatchObject({ new: 0, duplicates: 2 });
    expect(again.previouslyImported).not.toBeNull();
  });
});

describe("POST /api/v1/imports/commit: retries", () => {
  const text = csv("2026-03-04,Tea,40,expense,", "2026-03-05,Bus,10,expense,");

  it("returns the first result for the same key and request, and saves nothing more", async () => {
    const first = await commitOk(text, [2, 3], "same");
    const second = await commitOk(text, [3, 2], "same");
    expect(second).toEqual(first);
    expect(await db.transaction.count()).toBe(2);
    expect(await db.importBatch.count()).toBe(1);
  });

  it("saves one batch when identical requests arrive together", async () => {
    const [a, b] = await Promise.all([commit({ accountId, csv: text, keepLines: [2, 3] }, "race"), commit({ accountId, csv: text, keepLines: [2, 3] }, "race")]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(((await a.json()) as Batch).id).toBe(((await b.json()) as Batch).id);
    expect(await db.transaction.count()).toBe(2);
    expect(await db.importBatch.count()).toBe(1);
  });

  it.each([
    ["other rows", () => ({ accountId, csv: text, keepLines: [2] })],
    ["another file", () => ({ accountId, csv: csv("2026-03-04,Tea,41,expense,"), keepLines: [2, 3] })],
  ])("refuses the same key with %s", async (_, body) => {
    await commitOk(text, [2, 3], "reused");
    expect((await commit(body(), "reused")).status).toBe(422);
    expect(await db.transaction.count()).toBe(2);
  });

  it("refuses the same key for another account", async () => {
    await commitOk(text, [2, 3], "reused");
    const other = await newAccount(DEV_USER_ID);
    expect((await commit({ accountId: other.id, csv: text, keepLines: [2, 3] }, "reused")).status).toBe(422);
  });

  it("requires an Idempotency-Key", async () => {
    expect((await commit({ accountId, csv: text, keepLines: [2] }, null)).status).toBe(422);
    expect(await db.importBatch.count()).toBe(0);
  });
});

describe("POST /api/v1/imports/commit: refusals", () => {
  const text = csv("2026-03-04,Tea,40,expense,", "bad,Row,0,sideways,");
  const pathsOf = async (res: Response) => ((await res.json()) as { errors: { path: string }[] }).errors.map((e) => e.path);

  it.each([
    ["a row with errors", [3]],
    ["a line that is not in the file", [9]],
    ["the header line", [1]],
    ["the same line twice", [2, 2]],
    ["no lines", []],
  ])("refuses %s in keepLines and saves nothing", async (_, keepLines) => {
    const res = await commit({ accountId, csv: text, keepLines });
    expect(res.status).toBe(422);
    expect(await pathsOf(res)).toEqual(["keepLines"]);
    expect(await db.transaction.count()).toBe(0);
    expect(await db.importBatch.count()).toBe(0);
  });

  it("refuses an account that is missing or belongs to someone else", async () => {
    const stranger = await db.user.create({ data: {} });
    const theirs = await newAccount(stranger.id);
    expect((await commit({ accountId: theirs.id, csv: text, keepLines: [2] })).status).toBe(422);
    expect(await db.transaction.count()).toBe(0);
  });

  it("refuses a file with a missing column, a file over 1 MB and a body over 2 MB", async () => {
    expect((await commit({ accountId, csv: "date,description,amount\n2026-03-04,Tea,40", keepLines: [2] })).status).toBe(422);
    expect((await commit({ accountId, csv: "x".repeat(1024 * 1024 + 1), keepLines: [2] })).status).toBe(422);
    expect((await commit({ accountId, csv: "x".repeat(2 * 1024 * 1024 + 10), keepLines: [2] })).status).toBe(413);
  });

  it.each([
    ["an unknown field", { accountId: "x", csv: "a", keepLines: [2], category: "x" }],
    ["no keepLines", { accountId: "x", csv: "a" }],
    ["lines that are not whole numbers", { accountId: "x", csv: "a", keepLines: [2.5] }],
  ])("refuses a body with %s", async (_, body) => {
    expect((await commit(body)).status).toBe(422);
  });
});
