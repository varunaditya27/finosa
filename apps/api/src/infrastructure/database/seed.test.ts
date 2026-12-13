import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createPrismaClient } from "./client.ts";
import { DEFAULT_CATEGORIES, DEV_USER_ID, seedDatabase } from "./seed.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || new URL(url).pathname !== "/finosa_test") {
  throw new Error("TEST_DATABASE_URL must point at the finosa_test database");
}

const db = createPrismaClient(url);

describe("seedDatabase", () => {
  beforeAll(() => db.$connect());
  beforeEach(() => db.$executeRaw`TRUNCATE users CASCADE`);
  afterAll(() => db.$disconnect());

  it("creates the stand-in user with the default categories", async () => {
    await seedDatabase(db);

    const user = await db.user.findUnique({ where: { id: DEV_USER_ID } });
    const categories = await db.category.findMany({ where: { userId: DEV_USER_ID } });

    expect(user).not.toBeNull();
    expect(categories).toHaveLength(DEFAULT_CATEGORIES.length);
    expect(categories.map((c) => c.name)).toContain("Food and groceries");
  });

  it("can run twice without creating duplicates", async () => {
    await seedDatabase(db);
    await seedDatabase(db);

    expect(await db.user.count()).toBe(1);
    expect(await db.category.count()).toBe(DEFAULT_CATEGORIES.length);
  });

  it("refuses to run in production, so the stand-in user never reaches a hosted database", async () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      await expect(seedDatabase(db)).rejects.toThrow(/production/);
      expect(await db.user.count()).toBe(0);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
