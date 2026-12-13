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
let savings: string;
let wallet: string;

beforeAll(async () => {
  await db.$connect();
  server = await startServer(createApp({ logger: createTestLogger().logger, db }));
});
beforeEach(async () => {
  await db.$executeRaw`TRUNCATE users CASCADE`;
  await seedDatabase(db);
  await signInDevUser(db);
  savings = (await newAccount(DEV_USER_ID, "Savings")).id;
  wallet = (await newAccount(DEV_USER_ID, "Wallet")).id;
});
afterAll(async () => {
  await server.close();
  await db.$disconnect();
});

type TransferJson = {
  id: string;
  fromAccountId: string;
  toAccountId: string;
  amountMinor: string;
  currency: string;
  effectiveDate: string;
  description: string | null;
  createdAt: string;
};
type TxJson = { id: string; accountId: string; kind: string; amountMinor: string; transferId: string | null; counterpartAccountId: string | null };
type Page = { items: TxJson[]; totals: { count: number; incomeMinor: string; expenseMinor: string } };

function newAccount(userId: string, name: string, openingDate = "2026-01-01") {
  return db.account.create({
    data: { userId, name, type: "bank", openingBalanceMinor: 1_000_000n, openingBalanceDate: new Date(openingDate) },
  });
}

const base = () => `${server.baseUrl}/api/v1`;
const validBody = () => ({ fromAccountId: savings, toAccountId: wallet, amountMinor: "50000", effectiveDate: "2026-03-15" });

function transfer(body: unknown, key: string | null = `key-${Math.random()}`) {
  return apiFetch(`${base()}/transfers`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(key === null ? {} : { "idempotency-key": key }) },
    body: JSON.stringify(body),
  });
}

async function transferOk(body: Record<string, unknown> = {}, key?: string) {
  const res = await transfer({ ...validBody(), ...body }, key);
  expect(res.status).toBe(201);
  return (await res.json()) as TransferJson;
}

const balanceOf = async (id: string) =>
  BigInt(((await (await apiFetch(`${base()}/accounts/${id}/balance`)).json()) as { balanceMinor: string }).balanceMinor);
const list = async (query = "") => (await (await apiFetch(`${base()}/transactions${query}`)).json()) as Page;
const errorPaths = async (res: Response) => ((await res.json()) as { errors: { path: string }[] }).errors.map((e) => e.path);

describe("POST /transfers: saving", () => {
  it("writes the transfer and one leg in each account, and answers with the transfer", async () => {
    const body = await transferOk({ description: "Top up wallet" });
    expect(body).toMatchObject({
      fromAccountId: savings,
      toAccountId: wallet,
      amountMinor: "50000",
      currency: "INR",
      effectiveDate: "2026-03-15",
      description: "Top up wallet",
    });

    const legs = await db.transaction.findMany({ orderBy: { kind: "asc" } });
    expect(legs).toHaveLength(2);
    expect(legs.map((l) => [l.kind, l.accountId])).toEqual([["transfer_in", wallet], ["transfer_out", savings]]);
    for (const leg of legs) {
      expect(leg).toMatchObject({
        userId: DEV_USER_ID,
        amountMinor: 50000n,
        status: "posted",
        description: "Top up wallet",
        categoryId: null,
        origin: "manual",
        transferId: body.id,
      });
      expect(leg.effectiveDate.toISOString().slice(0, 10)).toBe("2026-03-15");
    }
  });

  it("moves money between the two balances and leaves the total alone", async () => {
    await transferOk();
    expect(await balanceOf(savings)).toBe(950_000n);
    expect(await balanceOf(wallet)).toBe(1_050_000n);
  });

  it("allows the opening day of the later account", async () => {
    await db.account.update({ where: { id: wallet }, data: { openingBalanceDate: new Date("2026-03-15") } });
    await transferOk();
    expect(await balanceOf(wallet)).toBe(1_050_000n);
  });
});

describe("POST /transfers: retries", () => {
  it("returns the first transfer for the same key and request, and saves nothing more", async () => {
    const first = await transferOk({}, "same");
    const second = await transferOk({}, "same");
    expect(second).toEqual(first);
    expect(await db.transfer.count()).toBe(1);
    expect(await db.transaction.count()).toBe(2);
  });

  it("saves one transfer when identical requests arrive together", async () => {
    const [a, b] = await Promise.all([transfer(validBody(), "race"), transfer(validBody(), "race")]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(((await a.json()) as TransferJson).id).toBe(((await b.json()) as TransferJson).id);
    expect(await db.transfer.count()).toBe(1);
    expect(await db.transaction.count()).toBe(2);
  });

  it.each([
    ["another amount", { amountMinor: "50001" }],
    ["another date", { effectiveDate: "2026-03-16" }],
    ["another note", { description: "Different" }],
  ])("refuses the same key with %s", async (_, change) => {
    await transferOk({}, "reused");
    expect((await transfer({ ...validBody(), ...change }, "reused")).status).toBe(422);
    expect(await db.transfer.count()).toBe(1);
  });

  it("refuses the same key with the accounts swapped", async () => {
    await transferOk({}, "reused");
    expect((await transfer({ ...validBody(), fromAccountId: wallet, toAccountId: savings }, "reused")).status).toBe(422);
  });

  it("requires an Idempotency-Key", async () => {
    expect((await transfer(validBody(), null)).status).toBe(422);
    expect(await db.transfer.count()).toBe(0);
  });
});

describe("POST /transfers: refusals", () => {
  const nothingSaved = async () => {
    expect(await db.transfer.count()).toBe(0);
    expect(await db.transaction.count()).toBe(0);
  };

  it("refuses the same account on both sides", async () => {
    const res = await transfer({ ...validBody(), toAccountId: savings });
    expect(res.status).toBe(422);
    expect(await errorPaths(res)).toEqual(["toAccountId"]);
    await nothingSaved();
  });

  it("refuses an account that is missing or belongs to someone else, the same way", async () => {
    const stranger = await db.user.create({ data: {} });
    const theirs = (await newAccount(stranger.id, "Theirs")).id;
    const missing = "00000000-0000-7000-8000-0000000000aa";
    const foreign = await transfer({ ...validBody(), toAccountId: theirs });
    const gone = await transfer({ ...validBody(), toAccountId: missing });
    expect([foreign.status, gone.status]).toEqual([422, 422]);
    const errorsOf = async (res: Response) => ((await res.json()) as { errors: unknown }).errors;
    expect(await errorsOf(foreign)).toEqual(await errorsOf(gone));
    const fromForeign = await transfer({ ...validBody(), fromAccountId: theirs });
    expect(await errorPaths(fromForeign)).toEqual(["fromAccountId"]);
    await nothingSaved();
  });

  it("refuses a date before either account opened, so the two sides can never be counted differently", async () => {
    await db.account.update({ where: { id: wallet }, data: { openingBalanceDate: new Date("2026-03-16") } });
    const res = await transfer(validBody());
    expect(res.status).toBe(422);
    expect(await errorPaths(res)).toEqual(["effectiveDate"]);
    await nothingSaved();
  });

  it.each([
    ["an amount of zero", { amountMinor: "0" }],
    ["a negative amount", { amountMinor: "-5" }],
    ["an amount written as a number", { amountMinor: 500 }],
    ["a date that does not exist", { effectiveDate: "2026-02-30" }],
    ["a blank note", { description: "   " }],
    ["a kind sent by the client", { kind: "transfer_in" }],
    ["a currency sent by the client", { currency: "USD" }],
    ["no destination", { toAccountId: undefined }],
  ])("refuses %s", async (_, change) => {
    expect((await transfer({ ...validBody(), ...change })).status).toBe(422);
    await nothingSaved();
  });
});

describe("transfers around the rest of the app", () => {
  async function setup() {
    await transferOk();
    await db.transaction.create({
      data: { userId: DEV_USER_ID, accountId: savings, kind: "income", amountMinor: 200_000n, effectiveDate: new Date("2026-03-10") },
    });
    await db.transaction.create({
      data: { userId: DEV_USER_ID, accountId: wallet, kind: "expense", amountMinor: 3_000n, effectiveDate: new Date("2026-03-11") },
    });
  }

  it("keeps transfers out of the income and expense of the monthly summary", async () => {
    await setup();
    const res = await apiFetch(`${base()}/summaries/monthly?month=2026-03`);
    expect(await res.json()).toMatchObject({ incomeMinor: "200000", expenseMinor: "3000" });
  });

  it("keeps transfers out of the income and expense totals of the list", async () => {
    await setup();
    expect((await list("?from=2026-03-01&to=2026-03-31")).totals).toMatchObject({ incomeMinor: "200000", expenseMinor: "3000" });
  });

  it("does not count a transfer as uncategorized", async () => {
    await setup();
    const page = await list("?uncategorized=true");
    expect(page.items.map((t) => t.kind)).toEqual(["expense", "income"]);
    expect(page.totals.count).toBe(2);
  });

  it("shows a transfer once across all accounts, as the sending leg pointing at the receiving account", async () => {
    const created = await transferOk();
    const page = await list();
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({ kind: "transfer_out", accountId: savings, transferId: created.id, counterpartAccountId: wallet });
    expect(page.totals.count).toBe(1);
  });

  it("shows each account its own leg, pointing at the other account", async () => {
    const created = await transferOk();
    expect((await list(`?accountId=${savings}`)).items[0]).toMatchObject({ kind: "transfer_out", counterpartAccountId: wallet });
    expect((await list(`?accountId=${wallet}`)).items[0]).toMatchObject({
      kind: "transfer_in",
      transferId: created.id,
      counterpartAccountId: savings,
    });
  });

  it("gives ordinary transactions no transfer fields", async () => {
    await setup();
    const income = (await list()).items.find((t) => t.kind === "income");
    expect(income).toMatchObject({ transferId: null, counterpartAccountId: null });
  });

  it("refuses to record a transfer kind through the transactions route", async () => {
    const res = await apiFetch(`${base()}/transactions`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "k" },
      body: JSON.stringify({ accountId: savings, kind: "transfer_in", amountMinor: "100", effectiveDate: "2026-03-15" }),
    });
    expect(res.status).toBe(422);
    expect(await db.transaction.count()).toBe(0);
  });

  it("refuses to give a transfer a category or to correct it, and changes nothing", async () => {
    await transferOk();
    const leg = await db.transaction.findFirstOrThrow({ where: { kind: "transfer_out" } });
    const food = await db.category.findFirstOrThrow({ where: { userId: DEV_USER_ID, kind: "expense" } });
    const patch = (categoryId: string | null) =>
      apiFetch(`${base()}/transactions/${leg.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ categoryId }),
      });
    expect((await patch(food.id)).status).toBe(409);
    expect((await patch(null)).status).toBe(409);
    const correction = await apiFetch(`${base()}/transactions/${leg.id}/corrections`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "fix" },
      body: JSON.stringify({ amountMinor: "100" }),
    });
    expect(correction.status).toBe(409);
    expect(await db.transaction.count({ where: { status: "posted" } })).toBe(2);
    expect(await db.transaction.count()).toBe(2);
  });
});
