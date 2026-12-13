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

async function makeAccount(userId = DEV_USER_ID) {
  return db.account.create({
    data: {
      userId,
      name: "Savings",
      type: "bank",
      openingBalanceMinor: 1_000_000n,
      openingBalanceDate: new Date("2026-03-10"),
    },
  });
}

function addTransaction(
  accountId: string,
  kind: "income" | "expense",
  amountMinor: bigint,
  effectiveDate: string,
  status: "posted" | "voided" = "posted",
) {
  return db.transaction.create({
    data: { userId: DEV_USER_ID, accountId, kind, amountMinor, status, effectiveDate: new Date(effectiveDate) },
  });
}

const getBalance = (id: string) => apiFetch(`${server.baseUrl}/api/v1/accounts/${id}/balance`);

describe("GET /accounts/:id/balance", () => {
  it("returns the opening balance when there are no transactions", async () => {
    const account = await makeAccount();
    const res = await getBalance(account.id);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      accountId: account.id,
      currency: "INR",
      balanceMinor: "1000000",
      openingBalanceDate: "2026-03-10",
    });
  });

  it("adds income and subtracts expense", async () => {
    const account = await makeAccount();
    await addTransaction(account.id, "income", 200_000n, "2026-03-15");
    await addTransaction(account.id, "expense", 125_000n, "2026-03-20");

    const body = (await (await getBalance(account.id)).json()) as { balanceMinor: string };
    expect(body.balanceMinor).toBe("1075000");
  });

  it("counts the opening date itself but not the day before", async () => {
    const account = await makeAccount();
    await addTransaction(account.id, "income", 5_000n, "2026-03-10");
    await addTransaction(account.id, "income", 700n, "2026-03-09");

    const body = (await (await getBalance(account.id)).json()) as { balanceMinor: string };
    expect(body.balanceMinor).toBe("1005000");
  });

  it("ignores voided transactions", async () => {
    const account = await makeAccount();
    await addTransaction(account.id, "expense", 300_000n, "2026-03-12", "voided");

    const body = (await (await getBalance(account.id)).json()) as { balanceMinor: string };
    expect(body.balanceMinor).toBe("1000000");
  });

  it("can go below zero when expenses exceed the opening balance", async () => {
    const account = await makeAccount();
    await addTransaction(account.id, "expense", 1_500_000n, "2026-03-12");

    const body = (await (await getBalance(account.id)).json()) as { balanceMinor: string };
    expect(body.balanceMinor).toBe("-500000");
  });

  it("does not count another account's transactions", async () => {
    const account = await makeAccount();
    const other = await makeAccount();
    await addTransaction(other.id, "income", 999n, "2026-03-15");

    const body = (await (await getBalance(account.id)).json()) as { balanceMinor: string };
    expect(body.balanceMinor).toBe("1000000");
  });

  it("answers 404 for another user's account and for a malformed id", async () => {
    const stranger = await db.user.create({ data: {} });
    const theirs = await makeAccount(stranger.id);

    expect((await getBalance(theirs.id)).status).toBe(404);
    expect((await getBalance("not-a-uuid")).status).toBe(404);
    expect((await getBalance("00000000-0000-7000-8000-0000000000ff")).status).toBe(404);
  });
});

function addTransfer(from: string, to: string, amountMinor: bigint, date: string) {
  const base = { userId: DEV_USER_ID, amountMinor, effectiveDate: new Date(date) };
  return db.transfer.create({
    data: {
      ...base,
      fromAccountId: from,
      toAccountId: to,
      idempotencyKey: `t-${Math.random()}`,
      legs: {
        create: [
          { ...base, accountId: from, kind: "transfer_out" },
          { ...base, accountId: to, kind: "transfer_in" },
        ],
      },
    },
  });
}

describe("balances with transfers", () => {
  const balanceOf = async (id: string) => ((await (await getBalance(id)).json()) as { balanceMinor: string }).balanceMinor;

  it("lowers the sending account and raises the receiving one by the same amount", async () => {
    const from = await makeAccount();
    const to = await makeAccount();
    await addTransfer(from.id, to.id, 250_000n, "2026-03-15");

    expect(await balanceOf(from.id)).toBe("750000");
    expect(await balanceOf(to.id)).toBe("1250000");
  });

  it("leaves the total across both accounts unchanged, next to ordinary transactions", async () => {
    const from = await makeAccount();
    const to = await makeAccount();
    await addTransaction(from.id, "income", 100_000n, "2026-03-12");
    await addTransfer(from.id, to.id, 40_000n, "2026-03-15");
    await addTransfer(to.id, from.id, 5_000n, "2026-03-16");

    expect(await balanceOf(from.id)).toBe("1065000");
    expect(await balanceOf(to.id)).toBe("1035000");
    expect(BigInt(await balanceOf(from.id)) + BigInt(await balanceOf(to.id))).toBe(2_100_000n);
  });

  it("counts a transfer in the as-of balance only from its day", async () => {
    const from = await makeAccount();
    const to = await makeAccount();
    await addTransfer(from.id, to.id, 250_000n, "2026-03-15");
    const on = async (id: string, date: string) =>
      ((await (await apiFetch(`${server.baseUrl}/api/v1/accounts/${id}/balance?asOf=${date}`)).json()) as { balanceMinor: string }).balanceMinor;

    expect(await on(from.id, "2026-03-14")).toBe("1000000");
    expect(await on(from.id, "2026-03-15")).toBe("750000");
    expect(await on(to.id, "2026-03-15")).toBe("1250000");
  });
});

describe("GET /accounts/:id/balance?asOf=", () => {
  const asOf = async (id: string, date: string) => apiFetch(`${server.baseUrl}/api/v1/accounts/${id}/balance?asOf=${date}`);
  const balanceAt = async (id: string, date: string) => ((await (await asOf(id, date)).json()) as { balanceMinor: string }).balanceMinor;

  it("counts everything up to and including that day, and nothing after", async () => {
    const account = await makeAccount();
    await addTransaction(account.id, "income", 200_000n, "2026-03-15");
    await addTransaction(account.id, "expense", 125_000n, "2026-03-20");
    await addTransaction(account.id, "expense", 7_000n, "2026-03-21");

    expect(await balanceAt(account.id, "2026-03-14")).toBe("1000000");
    expect(await balanceAt(account.id, "2026-03-15")).toBe("1200000");
    expect(await balanceAt(account.id, "2026-03-20")).toBe("1075000");
    expect(await balanceAt(account.id, "2026-12-31")).toBe("1068000");
  });

  it("counts the opening day when asked for that day", async () => {
    const account = await makeAccount();
    await addTransaction(account.id, "income", 5_000n, "2026-03-10");
    expect(await balanceAt(account.id, "2026-03-10")).toBe("1005000");
  });

  it("ignores voided transactions", async () => {
    const account = await makeAccount();
    await addTransaction(account.id, "expense", 300_000n, "2026-03-12", "voided");
    expect(await balanceAt(account.id, "2026-03-31")).toBe("1000000");
  });

  it("gives the same answer as the plain balance when the date is far in the future", async () => {
    const account = await makeAccount();
    await addTransaction(account.id, "income", 1n, "2026-03-15");
    const plain = ((await (await getBalance(account.id)).json()) as { balanceMinor: string }).balanceMinor;
    expect(await balanceAt(account.id, "2999-01-01")).toBe(plain);
  });

  it("refuses a date before the account opened", async () => {
    const account = await makeAccount();
    const res = await asOf(account.id, "2026-03-09");
    expect(res.status).toBe(422);
    expect(((await res.json()) as { errors: { path: string }[] }).errors.map((e) => e.path)).toEqual(["asOf"]);
  });

  it.each([["not a date", "yesterday"], ["a date that does not exist", "2026-02-30"], ["an unknown parameter", "2026-03-15&extra=1"]])(
    "refuses %s",
    async (_, value) => {
      const account = await makeAccount();
      expect((await asOf(account.id, value)).status).toBe(422);
    },
  );

  it("answers 404 for another user's account", async () => {
    const stranger = await db.user.create({ data: {} });
    const theirs = await makeAccount(stranger.id);
    expect((await asOf(theirs.id, "2026-03-15")).status).toBe(404);
  });
});

describe("balanceMinor on account responses", () => {
  const list = async () => (await (await apiFetch(`${server.baseUrl}/api/v1/accounts`)).json()) as { id: string; balanceMinor: string }[];

  it("lists each account with its own balance", async () => {
    const a = await makeAccount();
    const b = await makeAccount();
    await addTransaction(a.id, "income", 200_000n, "2026-03-15");
    await addTransaction(b.id, "expense", 50_000n, "2026-03-15");
    await addTransaction(b.id, "expense", 9n, "2026-03-09");

    const byId = Object.fromEntries((await list()).map((x) => [x.id, x.balanceMinor]));
    expect(byId).toEqual({ [a.id]: "1200000", [b.id]: "950000" });
  });

  it("returns the balance when getting one account", async () => {
    const account = await makeAccount();
    await addTransaction(account.id, "income", 1n, "2026-03-10");
    const body = (await (await apiFetch(`${server.baseUrl}/api/v1/accounts/${account.id}`)).json()) as { balanceMinor: string };
    expect(body.balanceMinor).toBe("1000001");
  });

  it("returns the opening balance when creating an account", async () => {
    const res = await apiFetch(`${server.baseUrl}/api/v1/accounts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "New", type: "cash", openingBalanceMinor: "42000", openingBalanceDate: "2026-05-01" }),
    });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { balanceMinor: string }).balanceMinor).toBe("42000");
  });
});
