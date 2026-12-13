import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../app.ts";
import { createPrismaClient } from "../../infrastructure/database/client.ts";
import { DEFAULT_CATEGORIES, seedDatabase } from "../../infrastructure/database/seed.ts";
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

const PASSWORD = "a long enough password";

const call = (path: string, init: { method?: string; body?: unknown; token?: string } = {}) =>
  fetch(`${server.baseUrl}/api/v1/auth/${path}`, {
    method: init.method ?? "POST",
    headers: {
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });

const signup = (email = "asha@example.com", password = PASSWORD) => call("signup", { body: { email, password } });
const login = (email: string, password: string) => call("login", { body: { email, password } });
const me = (token?: string) => call("me", { method: "GET", ...(token ? { token } : {}) });

type Session = { token: string; expiresAt: string; user: { id: string; email: string } };

describe("sign up", () => {
  it("creates the user, signs them in and returns a working token", async () => {
    const res = await signup();
    expect(res.status).toBe(201);
    const body = (await res.json()) as Session;
    expect(body.user.email).toBe("asha@example.com");

    const profile = await me(body.token);
    expect(profile.status).toBe(200);
    expect(await profile.json()).toEqual(body.user);
  });

  it("stores a hash, never the password", async () => {
    await signup();
    const user = await db.user.findUniqueOrThrow({ where: { email: "asha@example.com" } });
    expect(user.passwordHash).toMatch(/^\$argon2id\$/);
    expect(user.passwordHash).not.toContain(PASSWORD);
  });

  it("gives the new user the default categories", async () => {
    const { user } = (await (await signup()).json()) as Session;
    expect(await db.category.count({ where: { userId: user.id } })).toBe(DEFAULT_CATEGORIES.length);
  });

  it("treats emails that differ only in case or spaces as the same", async () => {
    const first = (await (await signup("  Asha@Example.com ")).json()) as Session;
    expect(first.user.email).toBe("asha@example.com");
    expect((await signup("ASHA@example.com")).status).toBe(409);
  });

  it.each([
    ["a short password", "asha@example.com", "short pass"],
    ["a very long password", "asha@example.com", "x".repeat(129)],
    ["a malformed email", "not-an-email", PASSWORD],
  ])("refuses %s", async (_name, email, password) => {
    expect((await signup(email, password)).status).toBe(422);
  });

  it("refuses fields it does not know", async () => {
    const res = await call("signup", { body: { email: "asha@example.com", password: PASSWORD, userId: "x" } });
    expect(res.status).toBe(422);
  });
});

describe("sign in", () => {
  beforeEach(async () => {
    await signup();
  });

  it("accepts the right password, whatever the email's case", async () => {
    const res = await login("ASHA@example.com", PASSWORD);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Session;
    expect((await me(body.token)).status).toBe(200);
  });

  it("answers a wrong password and an unknown email identically", async () => {
    const wrongPassword = await login("asha@example.com", "the wrong password");
    const unknownEmail = await login("nobody@example.com", PASSWORD);
    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    const strip = async (res: Response) => {
      const { requestId: _requestId, ...rest } = (await res.json()) as Record<string, unknown>;
      return rest;
    };
    expect(await strip(unknownEmail)).toEqual(await strip(wrongPassword));
  });

  it("spends the hashing time even when the email is unknown", async () => {
    const started = performance.now();
    await login("nobody@example.com", PASSWORD);
    // A lookup alone takes a few milliseconds; one Argon2 run takes about 80.
    expect(performance.now() - started).toBeGreaterThan(30);
  });
});

describe("session use", () => {
  it("refuses a missing or made-up token", async () => {
    expect((await me()).status).toBe(401);
    expect((await me("not-a-real-token")).status).toBe(401);
  });

  it("ends only the session that signed out", async () => {
    await signup();
    const phone = (await (await login("asha@example.com", PASSWORD)).json()) as Session;
    const laptop = (await (await login("asha@example.com", PASSWORD)).json()) as Session;

    expect((await call("logout", { token: phone.token })).status).toBe(204);
    expect((await me(phone.token)).status).toBe(401);
    expect((await me(laptop.token)).status).toBe(200);
  });
});
