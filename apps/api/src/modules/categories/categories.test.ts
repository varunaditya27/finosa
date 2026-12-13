import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../app.ts";
import { createPrismaClient } from "../../infrastructure/database/client.ts";
import { DEFAULT_CATEGORIES, seedDatabase } from "../../infrastructure/database/seed.ts";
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

type CategoryJson = { id: string; name: string; kind: "income" | "expense" };

describe("GET /categories", () => {
  it("lists the current user's categories by name", async () => {
    const res = await apiFetch(`${server.baseUrl}/api/v1/categories`);
    const body = (await res.json()) as CategoryJson[];

    expect(res.status).toBe(200);
    expect(body).toHaveLength(DEFAULT_CATEGORIES.length);
    expect(body.every((c) => /^[0-9a-f-]{36}$/.test(c.id))).toBe(true);
    const names = body.map((c) => c.name);
    expect(names).toEqual([...names].sort());
  });

  it("does not list another user's categories", async () => {
    const stranger = await db.user.create({ data: {} });
    await db.category.create({ data: { userId: stranger.id, name: "Secret", kind: "expense" } });

    const body = (await (await apiFetch(`${server.baseUrl}/api/v1/categories`)).json()) as CategoryJson[];
    expect(body.map((c) => c.name)).not.toContain("Secret");
  });
});
