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
beforeEach(async () => {
  await db.$executeRaw`TRUNCATE users CASCADE`;
  await db.$executeRaw`TRUNCATE login_attempts`;
  await seedDatabase(db);
});
afterAll(async () => {
  await server.close();
  await db.$disconnect();
});

const API = "/api/v1";
const ID = "00000000-0000-7000-8000-000000000001";
const PASSWORD = "a long enough password";

const call = (method: string, path: string, token?: string, body?: unknown) =>
  fetch(`${server.baseUrl}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

async function signup(email: string) {
  const res = await call("POST", `${API}/auth/signup`, undefined, { email, password: PASSWORD });
  return ((await res.json()) as { token: string }).token;
}

const PROTECTED: [string, string][] = [
  ["GET", "/accounts"],
  ["POST", "/accounts"],
  ["GET", `/accounts/${ID}`],
  ["GET", `/accounts/${ID}/balance`],
  ["GET", "/categories"],
  ["GET", "/transactions"],
  ["POST", "/transactions"],
  ["POST", `/transactions/${ID}/corrections`],
  ["PATCH", `/transactions/${ID}`],
  ["POST", "/transfers"],
  ["GET", "/summaries/monthly"],
  ["POST", "/imports/preview"],
  ["POST", "/imports/commit"],
  ["GET", "/suggestions"],
  ["POST", `/suggestions/${ID}/accept`],
  ["POST", `/suggestions/${ID}/correct`],
  ["POST", `/suggestions/${ID}/dismiss`],
  ["GET", "/recurring"],
  ["POST", `/recurring/${ID}/confirm`],
  ["POST", `/recurring/${ID}/dismiss`],
  ["GET", "/auth/me"],
  ["POST", "/auth/logout"],
];

describe("routes that need a session", () => {
  it.each(PROTECTED)("%s %s refuses a request with no token", async (method, path) => {
    const res = await call(method, API + path);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe("Bearer");
  });

  it.each(PROTECTED)("%s %s refuses a made-up token", async (method, path) => {
    expect((await call(method, API + path, "not-a-real-token")).status).toBe(401);
  });

  it("refuses a token after sign-out", async () => {
    const token = await signup("asha@example.com");
    await call("POST", `${API}/auth/logout`, token);
    expect((await call("GET", `${API}/accounts`, token)).status).toBe(401);
  });

  it.each(["Bearer", "bearer", "BEARER"])("accepts the %s scheme in any letter case", async (scheme) => {
    const token = await signup("asha@example.com");
    const res = await fetch(`${server.baseUrl}${API}/accounts`, { headers: { authorization: `${scheme} ${token}` } });
    expect(res.status).toBe(200);
  });

  it("accepts a good token", async () => {
    const token = await signup("asha@example.com");
    expect((await call("GET", `${API}/accounts`, token)).status).toBe(200);
  });
});

describe("routes anyone may call", () => {
  it("lets health, sign-up and sign-in through without a token", async () => {
    expect((await call("GET", "/health")).status).toBe(200);
    expect((await call("POST", `${API}/auth/signup`, undefined, {})).status).toBe(422);
    expect((await call("POST", `${API}/auth/login`, undefined, {})).status).toBe(422);
  });

  it("still answers 404 and 405 without a token", async () => {
    expect((await call("GET", "/nope")).status).toBe(404);
    expect((await call("POST", "/health")).status).toBe(405);
    expect((await call("DELETE", `${API}/accounts`)).status).toBe(405);
  });
});

describe("one user cannot reach another's data", () => {
  it("shows each user only their own accounts", async () => {
    const asha = await signup("asha@example.com");
    const ravi = await signup("ravi@example.com");
    const account = { name: "Savings", type: "bank", openingBalanceMinor: "100000", openingBalanceDate: "2026-01-01" };

    const res = await call("POST", `${API}/accounts`, asha, account);
    expect(res.status).toBe(201);
    const created = (await res.json()) as { id: string };

    expect(((await (await call("GET", `${API}/accounts`, asha)).json()) as unknown[]).length).toBe(1);
    expect(await (await call("GET", `${API}/accounts`, ravi)).json()).toEqual([]);
    expect((await call("GET", `${API}/accounts/${created.id}`, ravi)).status).toBe(404);
    expect((await call("GET", `${API}/accounts/${created.id}/balance`, ravi)).status).toBe(404);
  });

  it("shows each user only their own categories", async () => {
    const asha = await signup("asha@example.com");
    const ashaIds = ((await (await call("GET", `${API}/categories`, asha)).json()) as { id: string }[]).map((c) => c.id);
    const ravi = await signup("ravi@example.com");
    const raviIds = ((await (await call("GET", `${API}/categories`, ravi)).json()) as { id: string }[]).map((c) => c.id);
    expect(ashaIds.length).toBeGreaterThan(0);
    expect(ashaIds.filter((id) => raviIds.includes(id))).toEqual([]);
  });
});
