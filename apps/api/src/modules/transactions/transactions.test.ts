import { createEventBus } from "../../infrastructure/events/event-bus.ts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../app.ts";
import { HttpError } from "../../infrastructure/http/http-error.ts";
import { createAccountRepository } from "../accounts/accounts.repository.ts";
import { createAccountService } from "../accounts/accounts.service.ts";
import { createTransactionRepository } from "./transactions.repository.ts";
import { createTransactionService } from "./transactions.service.ts";
import { createPrismaClient } from "../../infrastructure/database/client.ts";
import { DEV_USER_ID, seedDatabase } from "../../infrastructure/database/seed.ts";
import { startServer } from "../../testing/start-server.ts";
import { createTestLogger } from "../../testing/test-logger.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || new URL(url).pathname !== "/finosa_test") {
  throw new Error("TEST_DATABASE_URL must point at the finosa_test database");
}

const db = createPrismaClient(url);
let server: Awaited<ReturnType<typeof startServer>>;
let accountId: string;
let foodId: string;
let salaryId: string;

beforeAll(async () => {
  await db.$connect();
  server = await startServer(createApp({ logger: createTestLogger().logger, db }));
});
beforeEach(async () => {
  await db.$executeRaw`TRUNCATE users CASCADE`;
  await seedDatabase(db);
  accountId = (await newAccount(DEV_USER_ID)).id;
  foodId = (await db.category.findFirstOrThrow({ where: { userId: DEV_USER_ID, name: "Food and groceries" } })).id;
  salaryId = (await db.category.findFirstOrThrow({ where: { userId: DEV_USER_ID, name: "Salary" } })).id;
});
afterAll(async () => {
  await server.close();
  await db.$disconnect();
});

type TxJson = {
  id: string;
  accountId: string;
  kind: string;
  amountMinor: string;
  currency: string;
  status: string;
  effectiveDate: string;
  description: string | null;
  categoryId: string | null;
  replacesId: string | null;
};
type Totals = { count: number; incomeMinor: string; expenseMinor: string };
type Page = { items: TxJson[]; nextCursor: string | null; totals: Totals };

const base = () => `${server.baseUrl}/api/v1/transactions`;
const validBody = () => ({ accountId, kind: "expense", amountMinor: "25000", effectiveDate: "2026-12-01" });

function buildService() {
  return createTransactionService({
    transactions: createTransactionRepository(db),
    accounts: createAccountService(createAccountRepository(db)),
    events: createEventBus(createTestLogger().logger),
  });
}

function newAccount(userId: string) {
  return db.account.create({
    data: { userId, name: "Main", type: "bank", openingBalanceMinor: 0n, openingBalanceDate: new Date("2026-01-01") },
  });
}

function post(body: unknown, key: string | null = "key-1") {
  return fetch(base(), {
    method: "POST",
    headers: { "content-type": "application/json", ...(key === null ? {} : { "idempotency-key": key }) },
    body: JSON.stringify(body),
  });
}

function insert(date: string, extra: { accountId?: string; categoryId?: string; status?: "posted" | "voided"; userId?: string } = {}) {
  return db.transaction.create({
    data: {
      userId: extra.userId ?? DEV_USER_ID,
      accountId: extra.accountId ?? accountId,
      kind: "expense",
      amountMinor: 100n,
      effectiveDate: new Date(date),
      categoryId: extra.categoryId,
      status: extra.status,
    },
  });
}

function correct(id: string, body: unknown, key: string | null = "fix-1") {
  return fetch(`${base()}/${id}/corrections`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(key === null ? {} : { "idempotency-key": key }) },
    body: JSON.stringify(body),
  });
}

async function recorded(body: Record<string, unknown> = {}, key = "orig-1"): Promise<TxJson> {
  const res = await post({ ...validBody(), ...body }, key);
  expect(res.status).toBe(201);
  return (await res.json()) as TxJson;
}

const statusOf = async (id: string) => (await db.transaction.findUniqueOrThrow({ where: { id } })).status;

async function list(query = ""): Promise<Page> {
  const res = await fetch(`${base()}${query}`);
  expect(res.status).toBe(200);
  return (await res.json()) as Page;
}

describe("POST /transactions", () => {
  it("records an expense and returns it", async () => {
    const res = await post({ ...validBody(), description: "  Chai  ", categoryId: foodId });
    const body = (await res.json()) as TxJson;

    expect(res.status).toBe(201);
    expect(body).toMatchObject({
      accountId,
      kind: "expense",
      amountMinor: "25000",
      currency: "INR",
      status: "posted",
      effectiveDate: "2026-12-01",
      description: "Chai",
      categoryId: foodId,
    });
    const stored = await db.transaction.findUniqueOrThrow({ where: { id: body.id } });
    expect(stored.idempotencyKey).toBe("key-1");
    expect(stored.userId).toBe(DEV_USER_ID);
  });

  it("records an income with an income category and no description", async () => {
    const res = await post({ ...validBody(), kind: "income", categoryId: salaryId });
    const body = (await res.json()) as TxJson;

    expect(res.status).toBe(201);
    expect(body).toMatchObject({ kind: "income", description: null, categoryId: salaryId });
  });

  it("answers 422 without an Idempotency-Key header and stores nothing", async () => {
    expect((await post(validBody(), null)).status).toBe(422);
    expect(await db.transaction.count()).toBe(0);
  });

  it.each([
    ["a zero amount", { amountMinor: "0" }],
    ["a negative amount", { amountMinor: "-5" }],
    ["an amount written as a number", { amountMinor: 250 }],
    ["a transfer kind", { kind: "transfer_in" }],
    ["a date that does not exist", { effectiveDate: "2026-02-30" }],
    ["a description over 200 characters", { description: "x".repeat(201) }],
    ["a currency from the client", { currency: "USD" }],
    ["an account id that is not a UUID", { accountId: "abc" }],
    ["an account that does not exist", { accountId: "00000000-0000-7000-8000-0000000000ff" }],
    ["a category that does not exist", { categoryId: "00000000-0000-7000-8000-0000000000ff" }],
  ])("rejects %s with 422 and stores nothing", async (_label, change) => {
    expect((await post({ ...validBody(), ...change })).status).toBe(422);
    expect(await db.transaction.count()).toBe(0);
  });

  it("rejects an income category on an expense", async () => {
    expect((await post({ ...validBody(), categoryId: salaryId })).status).toBe(422);
    expect(await db.transaction.count()).toBe(0);
  });

  it("gives the same answer for another user's account as for a missing one", async () => {
    const other = await db.user.create({ data: {} });
    const theirs = await newAccount(other.id);

    const missing = await post({ ...validBody(), accountId: "00000000-0000-7000-8000-0000000000ff" });
    const foreign = await post({ ...validBody(), accountId: theirs.id });

    const errorsOf = async (res: Response) => ((await res.json()) as { errors: unknown }).errors;
    expect(foreign.status).toBe(missing.status);
    expect(await errorsOf(foreign)).toEqual(await errorsOf(missing));
  });

  it("rejects another user's category", async () => {
    const other = await db.user.create({ data: {} });
    const theirs = await db.category.create({ data: { userId: other.id, name: "Food and groceries", kind: "expense" } });

    expect((await post({ ...validBody(), categoryId: theirs.id })).status).toBe(422);
  });

  describe("idempotency", () => {
    it("returns the first transaction when the same request is repeated", async () => {
      const first = (await (await post(validBody())).json()) as TxJson;
      const second = await post(validBody());

      expect(second.status).toBe(201);
      expect(((await second.json()) as TxJson).id).toBe(first.id);
      expect(await db.transaction.count()).toBe(1);
    });

    it("rejects the same key with a different body and keeps the first", async () => {
      await post(validBody());
      const res = await post({ ...validBody(), amountMinor: "99999" });

      expect(res.status).toBe(422);
      expect(await db.transaction.count()).toBe(1);
      expect((await db.transaction.findFirstOrThrow()).amountMinor).toBe(25000n);
    });

    it("treats a missing description and the same description as the same request", async () => {
      await post({ ...validBody(), description: "Chai" });
      expect((await post({ ...validBody(), description: " Chai " })).status).toBe(201);
      expect(await db.transaction.count()).toBe(1);
    });

    it("records two transactions for two different keys", async () => {
      await post(validBody(), "key-a");
      await post(validBody(), "key-b");
      expect(await db.transaction.count()).toBe(2);
    });

    // Called on the service, not over HTTP: HTTP requests arrive staggered, so the first one
    // finishes before the others look, and the lost-race path would never run.
    it("saves once when identical requests overlap", async () => {
      const service = buildService();
      const input = {
        accountId,
        kind: "expense" as const,
        amountMinor: 25000n,
        effectiveDate: "2026-12-01",
        description: null,
        categoryId: null,
      };

      const results = await Promise.all(Array.from({ length: 6 }, () => service.record(DEV_USER_ID, "race", input)));

      expect(new Set(results.map((t) => t.id)).size).toBe(1);
      expect(await db.transaction.count()).toBe(1);
    });
  });
});

describe("GET /transactions", () => {
  it("returns an empty page when there are none", async () => {
    expect(await list()).toEqual({ items: [], nextCursor: null, totals: { count: 0, incomeMinor: "0", expenseMinor: "0" } });
  });

  it("lists the newest date first, and the newest entry first within a date", async () => {
    const a = await insert("2026-12-01");
    const b = await insert("2026-12-03");
    const c = await insert("2026-12-01");

    const page = await list();

    expect(page.items.map((t) => t.id)).toEqual([b.id, c.id, a.id]);
  });

  it("hides voided transactions and other users' transactions", async () => {
    const other = await db.user.create({ data: {} });
    const theirs = await newAccount(other.id);
    const mine = await insert("2026-12-01");
    await insert("2026-12-02", { status: "voided" });
    await insert("2026-12-03", { userId: other.id, accountId: theirs.id });

    expect((await list()).items.map((t) => t.id)).toEqual([mine.id]);
  });

  it("filters by account, category and an inclusive date range", async () => {
    const second = await newAccount(DEV_USER_ID);
    const inFood = await insert("2026-12-05", { categoryId: foodId });
    await insert("2026-12-05");
    const onSecond = await insert("2026-12-05", { accountId: second.id });
    const early = await insert("2026-12-01");
    const late = await insert("2026-12-09");

    expect((await list(`?accountId=${second.id}`)).items.map((t) => t.id)).toEqual([onSecond.id]);
    expect((await list(`?categoryId=${foodId}`)).items.map((t) => t.id)).toEqual([inFood.id]);
    const ids = (await list("?from=2026-12-01&to=2026-12-09")).items.map((t) => t.id);
    expect(ids).toContain(early.id);
    expect(ids).toContain(late.id);
    expect((await list("?from=2026-12-02&to=2026-12-08")).items).toHaveLength(3);
  });

  it("returns an empty list, not an error, for another user's account id", async () => {
    const other = await db.user.create({ data: {} });
    const theirs = await newAccount(other.id);
    await insert("2026-12-01", { userId: other.id, accountId: theirs.id });

    expect((await list(`?accountId=${theirs.id}`)).items).toEqual([]);
  });

  it("walks every transaction exactly once with a cursor", async () => {
    for (const date of ["2026-12-01", "2026-12-02", "2026-12-02", "2026-12-03", "2026-12-04"]) {
      await insert(date);
    }

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: Page = await list(`?limit=2${cursor ? `&cursor=${cursor}` : ""}`);
      seen.push(...page.items.map((t) => t.id));
      cursor = page.nextCursor;
      pages++;
    } while (cursor);

    expect(pages).toBe(3);
    expect(new Set(seen).size).toBe(5);
    expect(seen).toEqual((await list()).items.map((t) => t.id));
  });

  it("returns no cursor when the last page is exactly full", async () => {
    await insert("2026-12-01");
    await insert("2026-12-02");
    expect((await list("?limit=2")).nextCursor).toBeNull();
  });

  it.each(["?limit=0", "?limit=101", "?limit=abc", "?cursor=garbage", "?from=2026-02-30", "?accountId=abc"])(
    "answers 422 for %s",
    async (query) => {
      expect((await fetch(`${base()}${query}`)).status).toBe(422);
    },
  );
});

describe("POST /transactions/:id/corrections", () => {
  it("voids the original and posts a replacement that points back to it", async () => {
    const original = await recorded({ description: "Chai", categoryId: foodId });

    const res = await correct(original.id, { amountMinor: "2500" });
    const replacement = (await res.json()) as TxJson;

    expect(res.status).toBe(201);
    expect(replacement).toMatchObject({
      amountMinor: "2500",
      status: "posted",
      replacesId: original.id,
      accountId,
      kind: "expense",
      effectiveDate: "2026-12-01",
      description: "Chai",
      categoryId: foodId,
    });
    expect(replacement.id).not.toBe(original.id);
    expect(await statusOf(original.id)).toBe("voided");
    expect(await db.transaction.count()).toBe(2);
  });

  it("corrects the date and the account in one call", async () => {
    const original = await recorded();
    const other = await newAccount(DEV_USER_ID);

    const res = await correct(original.id, { effectiveDate: "2026-11-30", accountId: other.id });

    expect(await res.json()).toMatchObject({ effectiveDate: "2026-11-30", accountId: other.id, amountMinor: "25000" });
  });

  it("leaves only the replacement in the list", async () => {
    const original = await recorded();
    const replacement = (await (await correct(original.id, { amountMinor: "2500" })).json()) as TxJson;

    expect((await list()).items.map((t) => t.id)).toEqual([replacement.id]);
  });

  it("can correct a replacement again, keeping the whole chain", async () => {
    const first = await recorded();
    const second = (await (await correct(first.id, { amountMinor: "2500" }, "fix-1")).json()) as TxJson;
    const third = (await (await correct(second.id, { amountMinor: "250" }, "fix-2")).json()) as TxJson;

    expect([await statusOf(first.id), await statusOf(second.id), await statusOf(third.id)]).toEqual([
      "voided",
      "voided",
      "posted",
    ]);
    expect(third.replacesId).toBe(second.id);
  });

  describe("idempotency", () => {
    it("returns the same replacement when the request is repeated", async () => {
      const original = await recorded();
      const first = (await (await correct(original.id, { amountMinor: "2500" })).json()) as TxJson;
      const again = await correct(original.id, { amountMinor: "2500" });

      expect(again.status).toBe(201);
      expect(((await again.json()) as TxJson).id).toBe(first.id);
      expect(await db.transaction.count()).toBe(2);
    });

    it("rejects the same key with a different change", async () => {
      const original = await recorded();
      await correct(original.id, { amountMinor: "2500" });

      expect((await correct(original.id, { amountMinor: "999" })).status).toBe(422);
      expect(await db.transaction.count()).toBe(2);
    });

    it("rejects a key already used to record a transaction, and leaves the original posted", async () => {
      const original = await recorded({}, "shared-key");

      expect((await correct(original.id, { amountMinor: "2500" }, "shared-key")).status).toBe(422);
      expect(await statusOf(original.id)).toBe("posted");
    });

    it("does not let a correction's key be replayed as a new recording", async () => {
      const original = await recorded();
      await correct(original.id, { amountMinor: "2500" }, "fix-1");

      const res = await post({ ...validBody(), amountMinor: "2500" }, "fix-1");

      expect(res.status).toBe(422);
      expect(await db.transaction.count()).toBe(2);
    });

    it("answers 422 without an Idempotency-Key header and changes nothing", async () => {
      const original = await recorded();

      expect((await correct(original.id, { amountMinor: "2500" }, null)).status).toBe(422);
      expect(await statusOf(original.id)).toBe("posted");
    });
  });

  it.each([
    ["an empty change", {}],
    ["a zero amount", { amountMinor: "0" }],
    ["an amount written as a number", { amountMinor: 250 }],
    ["a date that does not exist", { effectiveDate: "2026-02-30" }],
    ["a field that cannot be corrected", { description: "new", amountMinor: "2500" }],
    ["a change that changes nothing", { amountMinor: "25000" }],
    ["an account that does not exist", { accountId: "00000000-0000-7000-8000-0000000000ff" }],
  ])("rejects %s with 422 and leaves the original posted", async (_label, body) => {
    const original = await recorded();

    expect((await correct(original.id, body)).status).toBe(422);
    expect(await statusOf(original.id)).toBe("posted");
    expect(await db.transaction.count()).toBe(1);
  });

  it("rejects a change that changes nothing even when the transaction is itself a replacement", async () => {
    const first = await recorded();
    const second = (await (await correct(first.id, { amountMinor: "2500" }, "fix-1")).json()) as TxJson;

    expect((await correct(second.id, { amountMinor: "2500" }, "fix-2")).status).toBe(422);
    expect(await statusOf(second.id)).toBe("posted");
  });

  it("rejects another user's account as the new account", async () => {
    const original = await recorded();
    const other = await db.user.create({ data: {} });
    const theirs = await newAccount(other.id);

    expect((await correct(original.id, { accountId: theirs.id })).status).toBe(422);
    expect(await statusOf(original.id)).toBe("posted");
  });

  it("answers 404 for a missing, malformed or foreign transaction and touches nothing", async () => {
    const other = await db.user.create({ data: {} });
    const theirs = await insert("2026-12-01", { userId: other.id, accountId: (await newAccount(other.id)).id });

    for (const id of ["00000000-0000-7000-8000-0000000000ff", "abc", theirs.id]) {
      expect((await correct(id, { amountMinor: "2500" })).status).toBe(404);
    }
    expect(await statusOf(theirs.id)).toBe("posted");
  });

  it("answers 409 for a transaction that was already voided", async () => {
    const original = await recorded();
    await correct(original.id, { amountMinor: "2500" }, "fix-1");

    const res = await correct(original.id, { amountMinor: "300" }, "fix-2");

    expect(res.status).toBe(409);
    expect(await db.transaction.count()).toBe(2);
  });

  describe("when requests overlap", () => {
    const change = (amountMinor: bigint) => ({ amountMinor });

    it("lets only one of two different corrections win", async () => {
      const service = buildService();
      const original = await recorded();

      const results = await Promise.allSettled([
        service.correct(DEV_USER_ID, "fix-a", original.id, change(100n)),
        service.correct(DEV_USER_ID, "fix-b", original.id, change(200n)),
      ]);

      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(rejected[0]?.reason).toBeInstanceOf(HttpError);
      expect((rejected[0]?.reason as HttpError).status).toBe(409);
      expect(await db.transaction.count({ where: { replacesId: original.id } })).toBe(1);
      expect(await statusOf(original.id)).toBe("voided");
    });

    it("returns one replacement to identical overlapping retries", async () => {
      const service = buildService();
      const original = await recorded();

      const results = await Promise.all(
        Array.from({ length: 6 }, () => service.correct(DEV_USER_ID, "fix-1", original.id, change(100n))),
      );

      expect(new Set(results.map((t) => t.id)).size).toBe(1);
      expect(await db.transaction.count()).toBe(2);
    });

    it("rolls the void back when the key turns out to be taken", async () => {
      const service = buildService();
      const a = await recorded({}, "orig-a");
      const b = await recorded({}, "orig-b");

      const results = await Promise.allSettled([
        service.correct(DEV_USER_ID, "same-key", a.id, change(100n)),
        service.correct(DEV_USER_ID, "same-key", b.id, change(200n)),
      ]);

      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const voided = [await statusOf(a.id), await statusOf(b.id)].filter((status) => status === "voided");
      expect(voided).toHaveLength(1);
      expect(await db.transaction.count()).toBe(3);
    });
  });
});

describe("GET /transactions totals and the uncategorized filter", () => {
  function put(kind: "income" | "expense", amountMinor: bigint, date: string, extra: { categoryId?: string; status?: "posted" | "voided"; userId?: string; accountId?: string } = {}) {
    return db.transaction.create({
      data: {
        userId: extra.userId ?? DEV_USER_ID,
        accountId: extra.accountId ?? accountId,
        kind,
        amountMinor,
        effectiveDate: new Date(date),
        categoryId: extra.categoryId,
        status: extra.status,
      },
    });
  }

  it("totals every matching row, not just the page", async () => {
    await put("expense", 100n, "2026-12-01");
    await put("expense", 100n, "2026-12-02");
    await put("expense", 100n, "2026-12-03");
    await put("income", 500n, "2026-12-04");

    const page = await list("?limit=2");
    expect(page.items).toHaveLength(2);
    expect(page.totals).toEqual({ count: 4, incomeMinor: "500", expenseMinor: "300" });
  });

  it("gives the same totals on every page", async () => {
    for (const day of ["01", "02", "03"]) await put("expense", 100n, `2026-12-${day}`);

    const first = await list("?limit=2");
    const second = await list(`?limit=2&cursor=${first.nextCursor}`);
    expect(second.items).toHaveLength(1);
    expect(second.totals).toEqual(first.totals);
  });

  it("follows the filters, and leaves out voided rows and other users' rows", async () => {
    await put("expense", 100n, "2026-11-30");
    await put("expense", 200n, "2026-12-15", { categoryId: foodId });
    await put("expense", 400n, "2026-12-16", { categoryId: foodId, status: "voided" });
    const stranger = await db.user.create({ data: {} });
    const theirs = await newAccount(stranger.id);
    await put("expense", 800n, "2026-12-15", { userId: stranger.id, accountId: theirs.id });

    expect((await list("?from=2026-12-01&to=2026-12-31")).totals).toEqual({ count: 1, incomeMinor: "0", expenseMinor: "200" });
    expect((await list(`?categoryId=${foodId}`)).totals.expenseMinor).toBe("200");
  });

  it("lists only transactions without a category when uncategorized=true", async () => {
    await put("expense", 100n, "2026-12-01");
    await put("income", 700n, "2026-12-02");
    await put("expense", 200n, "2026-12-03", { categoryId: foodId });

    const page = await list("?uncategorized=true");
    expect(page.items.map((t) => t.amountMinor).sort()).toEqual(["100", "700"]);
    expect(page.totals).toEqual({ count: 2, incomeMinor: "700", expenseMinor: "100" });
  });

  it("answers 422 when uncategorized is combined with a category, or is not true", async () => {
    expect((await fetch(`${base()}?uncategorized=true&categoryId=${foodId}`)).status).toBe(422);
    expect((await fetch(`${base()}?uncategorized=false`)).status).toBe(422);
  });
});

describe("PATCH /transactions/:id (category)", () => {
  function patch(id: string, body: unknown) {
    return fetch(`${base()}/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }
  const errorPaths = async (res: Response) => ((await res.json()) as { errors: { path: string }[] }).errors.map((e) => e.path);

  it("sets a category and returns the transaction, leaving money and date alone", async () => {
    const tx = await recorded();
    const res = await patch(tx.id, { categoryId: foodId });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ...tx, categoryId: foodId });
    expect((await list("?uncategorized=true")).totals.count).toBe(0);
    expect((await list(`?categoryId=${foodId}`)).totals).toEqual({ count: 1, incomeMinor: "0", expenseMinor: "25000" });
  });

  it("clears the category with null", async () => {
    const tx = await recorded({ categoryId: foodId });
    const res = await patch(tx.id, { categoryId: null });
    expect(res.status).toBe(200);
    expect(((await res.json()) as TxJson).categoryId).toBeNull();
    expect((await list("?uncategorized=true")).totals.count).toBe(1);
  });

  it("answers 200 again when the same category is sent twice", async () => {
    const tx = await recorded();
    await patch(tx.id, { categoryId: foodId });
    const again = await patch(tx.id, { categoryId: foodId });
    expect(again.status).toBe(200);
    expect(((await again.json()) as TxJson).categoryId).toBe(foodId);
  });

  it("refuses a category of the other kind", async () => {
    const tx = await recorded();
    const res = await patch(tx.id, { categoryId: salaryId });
    expect(res.status).toBe(422);
    expect(await errorPaths(res)).toEqual(["categoryId"]);
    expect((await db.transaction.findUniqueOrThrow({ where: { id: tx.id } })).categoryId).toBeNull();
  });

  it("refuses a category that is missing or belongs to someone else, the same way", async () => {
    const stranger = await db.user.create({ data: {} });
    const theirs = await db.category.create({ data: { userId: stranger.id, name: "Theirs", kind: "expense" } });
    const tx = await recorded();
    const foreign = await patch(tx.id, { categoryId: theirs.id });
    const missing = await patch(tx.id, { categoryId: "00000000-0000-7000-8000-0000000000aa" });
    expect(foreign.status).toBe(422);
    expect(missing.status).toBe(422);
    const errorsOf = async (res: Response) => ((await res.json()) as { errors: unknown }).errors;
    expect(await errorsOf(foreign)).toEqual(await errorsOf(missing));
  });

  it("answers 409 for a voided transaction and leaves it alone", async () => {
    const tx = await recorded();
    expect((await correct(tx.id, { amountMinor: "30000" })).status).toBe(201);
    const res = await patch(tx.id, { categoryId: foodId });
    expect(res.status).toBe(409);
    expect((await db.transaction.findUniqueOrThrow({ where: { id: tx.id } })).categoryId).toBeNull();
  });

  it("answers 404 for a transaction that is missing, malformed or someone else's", async () => {
    const stranger = await db.user.create({ data: {} });
    const theirs = await insert("2026-12-01", { userId: stranger.id, accountId: (await newAccount(stranger.id)).id });
    expect((await patch("00000000-0000-7000-8000-0000000000aa", { categoryId: foodId })).status).toBe(404);
    expect((await patch("not-an-id", { categoryId: foodId })).status).toBe(404);
    expect((await patch(theirs.id, { categoryId: foodId })).status).toBe(404);
  });

  it.each([
    ["an empty body", {}],
    ["an unknown field", { categoryId: null, description: "x" }],
    ["a description only", { description: "x" }],
    ["a category that is not an id", { categoryId: "food" }],
  ])("refuses %s", async (_, body) => {
    const tx = await recorded();
    expect((await patch(tx.id, body)).status).toBe(422);
  });
});
