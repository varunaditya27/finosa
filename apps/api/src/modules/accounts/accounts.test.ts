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

type AccountJson = { id: string; name: string; openingBalanceMinor: string };

const valid = { name: "Savings", type: "bank", openingBalanceMinor: "1000000", openingBalanceDate: "2026-01-01" };

function post(body: unknown) {
  return apiFetch(`${server.baseUrl}/api/v1/accounts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /accounts", () => {
  it("creates an account for the current user and returns it", async () => {
    const res = await post(valid);
    const body = (await res.json()) as AccountJson;

    expect(res.status).toBe(201);
    expect(body).toMatchObject({
      name: "Savings",
      type: "bank",
      currency: "INR",
      openingBalanceMinor: "1000000",
      openingBalanceDate: "2026-01-01",
    });
    expect(body.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await db.account.count({ where: { userId: DEV_USER_ID } })).toBe(1);
  });

  it("accepts a zero opening balance and trims the name", async () => {
    const res = await post({ ...valid, name: "  Wallet  ", openingBalanceMinor: "0" });
    const body = (await res.json()) as AccountJson;

    expect(res.status).toBe(201);
    expect(body.name).toBe("Wallet");
    expect(body.openingBalanceMinor).toBe("0");
  });

  it("allows two accounts with the same name", async () => {
    expect((await post(valid)).status).toBe(201);
    expect((await post(valid)).status).toBe(201);
  });

  it.each([
    ["an empty name", { name: "   " }],
    ["a name over 80 characters", { name: "x".repeat(81) }],
    ["an unknown type", { type: "credit-card" }],
    ["a negative balance", { openingBalanceMinor: "-5" }],
    ["a balance written as a number", { openingBalanceMinor: 1000 }],
    ["a date that does not exist", { openingBalanceDate: "2026-02-30" }],
    ["a date with a time", { openingBalanceDate: "2026-01-01T10:00:00Z" }],
    ["a currency from the client", { currency: "USD" }],
  ])("rejects %s with 422 and stores nothing", async (_label, change) => {
    const res = await post({ ...valid, ...change });

    expect(res.status).toBe(422);
    expect(await db.account.count()).toBe(0);
  });

  it("rejects a missing field with 422", async () => {
    const { name: _name, ...withoutName } = valid;
    expect((await post(withoutName)).status).toBe(422);
  });
});

describe("GET /accounts", () => {
  it("lists the current user's accounts in creation order", async () => {
    await post({ ...valid, name: "First" });
    await post({ ...valid, name: "Second" });

    const res = await apiFetch(`${server.baseUrl}/api/v1/accounts`);
    const body = (await res.json()) as AccountJson[];

    expect(res.status).toBe(200);
    expect(body.map((a) => a.name)).toEqual(["First", "Second"]);
  });

  it("returns an empty list when there are none", async () => {
    const res = await apiFetch(`${server.baseUrl}/api/v1/accounts`);
    expect(await res.json()).toEqual([]);
  });

  it("does not list another user's accounts", async () => {
    const other = await db.user.create({ data: {} });
    await db.account.create({
      data: { userId: other.id, name: "Theirs", type: "bank", openingBalanceMinor: 0n, openingBalanceDate: new Date("2026-01-01") },
    });

    const res = await apiFetch(`${server.baseUrl}/api/v1/accounts`);
    expect(await res.json()).toEqual([]);
  });
});

describe("GET /accounts/:id", () => {
  it("returns one account", async () => {
    const created = (await (await post(valid)).json()) as AccountJson;

    const res = await apiFetch(`${server.baseUrl}/api/v1/accounts/${created.id}`);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(created);
  });

  it("answers 404 for an id that does not exist", async () => {
    const res = await apiFetch(`${server.baseUrl}/api/v1/accounts/00000000-0000-7000-8000-0000000000ff`);
    expect(res.status).toBe(404);
  });

  it("answers 404 for an id that is not a UUID", async () => {
    const res = await apiFetch(`${server.baseUrl}/api/v1/accounts/abc`);
    expect(res.status).toBe(404);
  });

  it("answers 404, not 403, for another user's account", async () => {
    const other = await db.user.create({ data: {} });
    const theirs = await db.account.create({
      data: { userId: other.id, name: "Theirs", type: "bank", openingBalanceMinor: 0n, openingBalanceDate: new Date("2026-01-01") },
    });

    const res = await apiFetch(`${server.baseUrl}/api/v1/accounts/${theirs.id}`);
    expect(res.status).toBe(404);
  });
});
