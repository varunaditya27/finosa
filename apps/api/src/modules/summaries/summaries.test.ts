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

beforeAll(async () => {
  await db.$connect();
  server = await startServer(createApp({ logger: createTestLogger().logger, db }));
});
beforeEach(async () => {
  await db.$executeRaw`TRUNCATE users CASCADE`;
  await seedDatabase(db);
  await signInDevUser(db);
});
afterAll(async () => {
  await server.close();
  await db.$disconnect();
});

type Summary = {
  month: string;
  incomeMinor: string;
  expenseMinor: string;
  expenseByCategory: { categoryId: string | null; name: string; amountMinor: string }[];
};

async function makeAccount(userId = DEV_USER_ID) {
  return db.account.create({
    data: { userId, name: "Savings", type: "bank", openingBalanceMinor: 0n, openingBalanceDate: new Date("2026-01-01") },
  });
}

async function expenseCategories() {
  return db.category.findMany({ where: { userId: DEV_USER_ID, kind: "expense" }, orderBy: { name: "asc" } });
}

function addTransaction(
  accountId: string,
  kind: "income" | "expense",
  amountMinor: bigint,
  effectiveDate: string,
  extra: { status?: "posted" | "voided"; categoryId?: string; userId?: string } = {},
) {
  return db.transaction.create({
    data: {
      userId: extra.userId ?? DEV_USER_ID,
      accountId,
      kind,
      amountMinor,
      effectiveDate: new Date(effectiveDate),
      status: extra.status ?? "posted",
      categoryId: extra.categoryId,
    },
  });
}

const get = (query: string) => apiFetch(`${server.baseUrl}/api/v1/summaries/monthly${query}`);
const summary = async (query: string) => (await (await get(query)).json()) as Summary;

describe("GET /summaries/monthly", () => {
  it("returns zeros for a month with no transactions", async () => {
    expect(await summary("?month=2026-11")).toEqual({
      month: "2026-11",
      incomeMinor: "0",
      expenseMinor: "0",
      expenseByCategory: [],
    });
  });

  it("totals income and expense separately and splits expense by category, largest first", async () => {
    const account = await makeAccount();
    const [first, second] = await expenseCategories();
    await addTransaction(account.id, "income", 5_000_000n, "2026-11-05");
    await addTransaction(account.id, "expense", 100_000n, "2026-11-06", { categoryId: first!.id });
    await addTransaction(account.id, "expense", 250_000n, "2026-11-07", { categoryId: second!.id });
    await addTransaction(account.id, "expense", 50_000n, "2026-11-08", { categoryId: first!.id });

    const body = await summary("?month=2026-11");
    expect(body.incomeMinor).toBe("5000000");
    expect(body.expenseMinor).toBe("400000");
    expect(body.expenseByCategory).toEqual([
      { categoryId: second!.id, name: second!.name, amountMinor: "250000" },
      { categoryId: first!.id, name: first!.name, amountMinor: "150000" },
    ]);
  });

  it("puts expenses without a category in an Uncategorized bucket", async () => {
    const account = await makeAccount();
    await addTransaction(account.id, "expense", 70_000n, "2026-11-10");

    const body = await summary("?month=2026-11");
    expect(body.expenseByCategory).toEqual([{ categoryId: null, name: "Uncategorized", amountMinor: "70000" }]);
  });

  it("counts the first and last day of the month and nothing outside", async () => {
    const account = await makeAccount();
    await addTransaction(account.id, "expense", 1n, "2026-10-31");
    await addTransaction(account.id, "expense", 10n, "2026-11-01");
    await addTransaction(account.id, "expense", 100n, "2026-11-30");
    await addTransaction(account.id, "expense", 1000n, "2026-12-01");

    expect((await summary("?month=2026-11")).expenseMinor).toBe("110");
  });

  it("includes the 29th of February in a leap year", async () => {
    const account = await makeAccount();
    await addTransaction(account.id, "expense", 5n, "2028-02-29");
    await addTransaction(account.id, "expense", 7n, "2028-03-01");

    expect((await summary("?month=2028-02")).expenseMinor).toBe("5");
  });

  it("ignores voided transactions", async () => {
    const account = await makeAccount();
    await addTransaction(account.id, "expense", 900n, "2026-11-10", { status: "voided" });
    await addTransaction(account.id, "income", 800n, "2026-11-10", { status: "voided" });

    const body = await summary("?month=2026-11");
    expect(body.expenseMinor).toBe("0");
    expect(body.incomeMinor).toBe("0");
  });

  it("does not count another user's transactions", async () => {
    const stranger = await db.user.create({ data: {} });
    const theirs = await makeAccount(stranger.id);
    await addTransaction(theirs.id, "expense", 999n, "2026-11-10", { userId: stranger.id });

    expect((await summary("?month=2026-11")).expenseMinor).toBe("0");
  });

  it("narrows to one account when accountId is given", async () => {
    const a = await makeAccount();
    const b = await makeAccount();
    await addTransaction(a.id, "expense", 10n, "2026-11-10");
    await addTransaction(b.id, "expense", 20n, "2026-11-10");

    expect((await summary("?month=2026-11")).expenseMinor).toBe("30");
    expect((await summary(`?month=2026-11&accountId=${b.id}`)).expenseMinor).toBe("20");
  });

  it("answers 422 for an account that is missing or belongs to someone else", async () => {
    const stranger = await db.user.create({ data: {} });
    const theirs = await makeAccount(stranger.id);

    expect((await get(`?month=2026-11&accountId=${theirs.id}`)).status).toBe(422);
    expect((await get("?month=2026-11&accountId=00000000-0000-7000-8000-0000000000ff")).status).toBe(422);
  });

  it.each(["", "?month=", "?month=2026-13", "?month=2026-00", "?month=2026-1", "?month=2026-11-01", "?month=abcd-ef"])(
    "answers 422 for the month query %j",
    async (query) => {
      expect((await get(query)).status).toBe(422);
    },
  );

  it("rejects unknown query fields", async () => {
    expect((await get("?month=2026-11&currency=USD")).status).toBe(422);
  });
});
