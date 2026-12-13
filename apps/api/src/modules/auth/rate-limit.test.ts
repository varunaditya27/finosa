import { createHash, randomBytes } from "node:crypto";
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
let direct: Awaited<ReturnType<typeof startServer>>;
let behindProxy: Awaited<ReturnType<typeof startServer>>;

beforeAll(async () => {
  await db.$connect();
  const logger = createTestLogger().logger;
  direct = await startServer(createApp({ logger, db }));
  behindProxy = await startServer(createApp({ logger, db, trustedProxyHops: 1 }));
});
beforeEach(async () => {
  await db.$executeRaw`TRUNCATE users CASCADE`;
  await db.$executeRaw`TRUNCATE login_attempts`;
  await seedDatabase(db);
});
afterAll(async () => {
  await direct.close();
  await behindProxy.close();
  await db.$disconnect();
});

const PASSWORD = "a long enough password";
const MINUTE_MS = 60 * 1000;

const post = (server: typeof direct, path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${server.baseUrl}/api/v1/auth/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
const signup = (email: string) => post(direct, "signup", { email, password: PASSWORD });
const login = (email: string, password: string) => post(direct, "login", { email, password });
const emailHash = (email: string) => createHash("sha256").update(email).digest();

async function failTimes(n: number, email: string) {
  for (let i = 0; i < n; i++) expect((await login(email, "the wrong password")).status).toBe(401);
}

describe("limit per email", () => {
  beforeEach(async () => {
    await signup("asha@example.com");
    await signup("ravi@example.com");
    // A sign-up leaves a row behind; the tests below start a few minutes later, with none.
    await db.loginAttempt.deleteMany();
  });

  it("blocks the sixth try within two minutes and says when to come back", async () => {
    await failTimes(5, "asha@example.com");
    const res = await login("asha@example.com", "the wrong password");
    expect(res.status).toBe(429);
    const wait = Number(res.headers.get("retry-after"));
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(120);
  });

  it("blocks the right password too while the limit is tripped", async () => {
    await failTimes(5, "asha@example.com");
    expect((await login("asha@example.com", PASSWORD)).status).toBe(429);
  });

  it("leaves other emails alone", async () => {
    await failTimes(5, "asha@example.com");
    expect((await login("ravi@example.com", PASSWORD)).status).toBe(200);
  });

  it("lets the person back in once the failures are over two minutes old", async () => {
    await failTimes(5, "asha@example.com");
    await db.loginAttempt.updateMany({ data: { createdAt: new Date(Date.now() - 2 * MINUTE_MS - 1000) } });
    expect((await login("asha@example.com", PASSWORD)).status).toBe(200);
  });

  it("still blocks when the failures are a minute and a half old", async () => {
    await failTimes(5, "asha@example.com");
    await db.loginAttempt.updateMany({ data: { createdAt: new Date(Date.now() - 90 * 1000) } });
    expect((await login("asha@example.com", PASSWORD)).status).toBe(429);
  });

  it("lets no more than five wrong guesses through when they all arrive at once", async () => {
    const statuses = await Promise.all(Array.from({ length: 12 }, () => login("asha@example.com", "the wrong password").then((r) => r.status)));
    expect(statuses.filter((s) => s === 401).length).toBeLessThanOrEqual(5);
    expect(statuses.filter((s) => s === 429).length).toBeGreaterThanOrEqual(7);
    expect(await db.loginAttempt.count()).toBeLessThanOrEqual(5);
  });

  it("does not count successful sign-ins", async () => {
    for (let i = 0; i < 7; i++) expect((await login("asha@example.com", PASSWORD)).status).toBe(200);
  });

  it("does not extend the lock when blocked tries keep coming", async () => {
    await failTimes(5, "asha@example.com");
    await login("asha@example.com", "the wrong password");
    await login("asha@example.com", "the wrong password");
    expect(await db.loginAttempt.count()).toBe(5);
  });

  it("stores a hash of the email, not the email", async () => {
    await failTimes(1, "asha@example.com");
    const row = await db.loginAttempt.findFirstOrThrow();
    expect(Buffer.from(row.emailHash).equals(emailHash("asha@example.com"))).toBe(true);
  });

  it("counts a sign-up for a taken email as a failure, and shares the limit with sign-in", async () => {
    for (let i = 0; i < 5; i++) expect((await signup("asha@example.com")).status).toBe(409);
    expect((await signup("asha@example.com")).status).toBe(429);
    expect((await login("asha@example.com", PASSWORD)).status).toBe(429);
  });
});

describe("limit per address", () => {
  const fill = (address: string, count: number) =>
    db.loginAttempt.createMany({ data: Array.from({ length: count }, () => ({ emailHash: randomBytes(32), address })) });

  it("blocks an address after 20 failures in five minutes, whatever email it tries", async () => {
    await fill("203.0.113.5", 20);
    const res = await post(behindProxy, "login", { email: "new@example.com", password: PASSWORD }, { "x-forwarded-for": "203.0.113.5" });
    expect(res.status).toBe(429);
  });

  it("lets the address back in after five minutes", async () => {
    await fill("203.0.113.5", 20);
    await db.loginAttempt.updateMany({ data: { createdAt: new Date(Date.now() - 5 * MINUTE_MS - 1000) } });
    const res = await post(behindProxy, "login", { email: "new@example.com", password: PASSWORD }, { "x-forwarded-for": "203.0.113.5" });
    expect(res.status).toBe(401);
  });

  it("still blocks when the failures are four minutes old", async () => {
    await fill("203.0.113.5", 20);
    await db.loginAttempt.updateMany({ data: { createdAt: new Date(Date.now() - 4 * MINUTE_MS) } });
    const res = await post(behindProxy, "login", { email: "new@example.com", password: PASSWORD }, { "x-forwarded-for": "203.0.113.5" });
    expect(res.status).toBe(429);
  });

  it("counts every sign-up, successful or not, so one address cannot create accounts without limit", async () => {
    await fill("203.0.113.5", 19);
    const asSignup = (email: string) =>
      post(behindProxy, "signup", { email, password: PASSWORD }, { "x-forwarded-for": "203.0.113.5" });
    expect((await asSignup("one@example.com")).status).toBe(201);
    expect((await asSignup("two@example.com")).status).toBe(429);
    expect(await db.user.count({ where: { email: "two@example.com" } })).toBe(0);
  });

  it("does not block other addresses", async () => {
    await fill("203.0.113.5", 20);
    const res = await post(behindProxy, "login", { email: "new@example.com", password: PASSWORD }, { "x-forwarded-for": "198.51.100.1" });
    expect(res.status).toBe(401);
  });

  it("uses the address the proxy added, not one the caller wrote", async () => {
    await fill("203.0.113.5", 20);
    const res = await post(
      behindProxy,
      "login",
      { email: "new@example.com", password: PASSWORD },
      { "x-forwarded-for": "6.6.6.6, 203.0.113.5" },
    );
    expect(res.status).toBe(429);
  });
});
