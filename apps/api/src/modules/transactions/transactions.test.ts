import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../app.ts";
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
};
type Page = { items: TxJson[]; nextCursor: string | null };

const base = () => `${server.baseUrl}/api/v1/transactions`;
const validBody = () => ({ accountId, kind: "expense", amountMinor: "25000", effectiveDate: "2026-12-01" });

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
      const service = createTransactionService({
        transactions: createTransactionRepository(db),
        accounts: createAccountService(createAccountRepository(db)),
      });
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
    expect(await list()).toEqual({ items: [], nextCursor: null });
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
