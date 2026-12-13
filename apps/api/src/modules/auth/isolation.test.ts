import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../app.ts";
import { createPrismaClient } from "../../infrastructure/database/client.ts";
import { seedDatabase } from "../../infrastructure/database/seed.ts";
import { startServer } from "../../testing/start-server.ts";
import { createTestLogger } from "../../testing/test-logger.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || new URL(url).pathname !== "/finosa_test") {
  throw new Error("TEST_DATABASE_URL must point at the finosa_test database");
}

const db = createPrismaClient(url);
let server: Awaited<ReturnType<typeof startServer>>;

beforeAll(async () => {
  await db.$connect();
  server = await startServer(createApp({ logger: createTestLogger().logger, db }));
});
afterAll(async () => {
  await server.close();
  await db.$disconnect();
});

const API = () => `${server.baseUrl}/api/v1`;
const PASSWORD = "a long enough password";

async function signup(email: string) {
  const res = await fetch(`${API()}/auth/signup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const { token, user } = (await res.json()) as { token: string; user: { id: string } };
  return { token, id: user.id };
}

const call = (token: string, method: string, path: string, body?: unknown, key?: string) =>
  fetch(`${API()}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(key ? { "idempotency-key": key } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const failedFields = async (res: Response) =>
  ((await res.json()) as { errors?: { path: string }[] }).errors?.map((e) => e.path) ?? [];

let asha: { token: string; id: string };
let ravi: { token: string; id: string };
let ashaAccount: string;
let ashaOtherAccount: string;
let ashaTransaction: string;
let ashaCategory: string;

beforeEach(async () => {
  await db.$executeRaw`TRUNCATE users, outbox_events CASCADE`;
  await db.$executeRaw`TRUNCATE login_attempts`;
  await seedDatabase(db);
  asha = await signup("asha@example.com");
  ravi = await signup("ravi@example.com");

  const account = (name: string) =>
    db.account.create({
      data: { userId: asha.id, name, type: "bank", openingBalanceMinor: 0n, openingBalanceDate: new Date("2026-01-01") },
    });
  ashaAccount = (await account("Main")).id;
  ashaOtherAccount = (await account("Wallet")).id;
  ashaCategory = (await db.category.findFirstOrThrow({ where: { userId: asha.id, name: "Food and groceries" } })).id;
  ashaTransaction = (
    await db.transaction.create({
      data: { userId: asha.id, accountId: ashaAccount, kind: "expense", amountMinor: 25000n, effectiveDate: new Date("2026-03-10") },
    })
  ).id;
});

describe("transactions", () => {
  it("lists none of another user's", async () => {
    expect(((await (await call(ravi.token, "GET", "/transactions")).json()) as { items: unknown[] }).items).toEqual([]);
    expect(((await (await call(asha.token, "GET", "/transactions")).json()) as { items: unknown[] }).items).toHaveLength(1);
  });

  it("cannot change the category of, or correct, another user's", async () => {
    expect((await call(ravi.token, "PATCH", `/transactions/${ashaTransaction}`, { categoryId: null })).status).toBe(404);
    const correction = await call(ravi.token, "POST", `/transactions/${ashaTransaction}/corrections`, { amountMinor: "1" }, "k1");
    expect(correction.status).toBe(404);
    expect((await db.transaction.findUniqueOrThrow({ where: { id: ashaTransaction } })).status).toBe("posted");
  });

  it("cannot record against another user's account or category", async () => {
    const body = { accountId: ashaAccount, kind: "expense", amountMinor: "100", effectiveDate: "2026-03-11" };
    const onAccount = await call(ravi.token, "POST", "/transactions", body, "k1");
    expect(onAccount.status).toBe(422);
    expect(await failedFields(onAccount)).toContain("accountId");

    const raviAccount = await db.account.create({
      data: { userId: ravi.id, name: "Mine", type: "bank", openingBalanceMinor: 0n, openingBalanceDate: new Date("2026-01-01") },
    });
    const withCategory = await call(ravi.token, "POST", "/transactions", { ...body, accountId: raviAccount.id, categoryId: ashaCategory }, "k2");
    expect(withCategory.status).toBe(422);
    expect(await failedFields(withCategory)).toContain("categoryId");
  });

  it("lets two users use the same idempotency key without clashing", async () => {
    const raviAccount = await db.account.create({
      data: { userId: ravi.id, name: "Mine", type: "bank", openingBalanceMinor: 0n, openingBalanceDate: new Date("2026-01-01") },
    });
    const body = (accountId: string) => ({ accountId, kind: "expense", amountMinor: "100", effectiveDate: "2026-03-11" });
    expect((await call(asha.token, "POST", "/transactions", body(ashaAccount), "same-key")).status).toBe(201);
    expect((await call(ravi.token, "POST", "/transactions", body(raviAccount.id), "same-key")).status).toBe(201);
  });
});

describe("summaries, transfers and imports", () => {
  it("counts none of another user's money in a summary", async () => {
    const summary = async (token: string) => (await (await call(token, "GET", "/summaries/monthly?month=2026-03")).json()) as { expenseMinor: string };
    expect((await summary(asha.token)).expenseMinor).toBe("25000");
    expect((await summary(ravi.token)).expenseMinor).toBe("0");
  });

  it("cannot move money between another user's accounts", async () => {
    const res = await call(
      ravi.token,
      "POST",
      "/transfers",
      { fromAccountId: ashaAccount, toAccountId: ashaOtherAccount, amountMinor: "100", effectiveDate: "2026-03-11" },
      "k1",
    );
    expect(res.status).toBe(422);
    expect(await failedFields(res)).toContain("fromAccountId");
  });

  it("cannot import into another user's account", async () => {
    const preview = await call(ravi.token, "POST", "/imports/preview", { accountId: ashaAccount, csv: "x" });
    expect(preview.status).toBe(422);
    expect(await failedFields(preview)).toContain("accountId");

    const commit = await call(ravi.token, "POST", "/imports/commit", { accountId: ashaAccount, csv: "x", keepLines: [2] }, "k1");
    expect(commit.status).toBe(422);
    expect(await failedFields(commit)).toContain("accountId");
  });
});

describe("suggestions and repeating payments", () => {
  it("shows and resolves none of another user's category guesses", async () => {
    const suggestion = await db.categorySuggestion.create({
      data: { userId: asha.id, transactionId: ashaTransaction, categoryId: ashaCategory, confidence: 0.6, reason: "test", model: "rules", modelVersion: "1" },
    });
    const list = async (token: string) => ((await (await call(token, "GET", "/suggestions")).json()) as { items: unknown[] }).items;
    expect(await list(asha.token)).toHaveLength(1);
    expect(await list(ravi.token)).toEqual([]);
    for (const action of ["accept", "dismiss"]) {
      expect((await call(ravi.token, "POST", `/suggestions/${suggestion.id}/${action}`)).status).toBe(404);
    }
    expect((await call(ravi.token, "POST", `/suggestions/${suggestion.id}/correct`, { categoryId: ashaCategory })).status).toBe(404);
    expect((await db.categorySuggestion.findUniqueOrThrow({ where: { id: suggestion.id } })).status).toBe("pending");
  });

  it("shows and resolves none of another user's repeating payments", async () => {
    const candidate = await db.recurringCandidate.create({
      data: {
        userId: asha.id, kind: "expense", payeeKey: "netflix com", label: "NETFLIX", frequency: "monthly", typicalAmountMinor: 64900n,
        lastDate: new Date("2026-11-14"), nextExpectedDate: new Date("2026-12-14"), occurrences: 3, confidence: 0.6, reason: "test", model: "rules", modelVersion: "1",
      },
    });
    const list = async (token: string) => ((await (await call(token, "GET", "/recurring")).json()) as { items: unknown[] }).items;
    expect(await list(asha.token)).toHaveLength(1);
    expect(await list(ravi.token)).toEqual([]);
    for (const action of ["confirm", "dismiss"]) {
      expect((await call(ravi.token, "POST", `/recurring/${candidate.id}/${action}`)).status).toBe(404);
    }
    expect((await db.recurringCandidate.findUniqueOrThrow({ where: { id: candidate.id } })).status).toBe("pending");
  });
});
