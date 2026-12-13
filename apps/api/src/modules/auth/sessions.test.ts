import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPrismaClient } from "../../infrastructure/database/client.ts";
import { createSessionService } from "./sessions.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || new URL(url).pathname !== "/finosa_test") {
  throw new Error("TEST_DATABASE_URL must point at the finosa_test database");
}

const db = createPrismaClient(url);
const sessions = createSessionService(db);
const DAY_MS = 24 * 60 * 60 * 1000;
let userId: string;

beforeAll(() => db.$connect());
beforeEach(async () => {
  await db.$executeRaw`TRUNCATE users CASCADE`;
  userId = (await db.user.create({ data: { email: "asha@example.com", passwordHash: "x" } })).id;
});
afterAll(() => db.$disconnect());

const rowFor = (token: string) =>
  db.session.findUnique({ where: { tokenHash: createHash("sha256").update(token).digest() } });

describe("sessions", () => {
  it("stores only a hash of the token", async () => {
    const { token } = await sessions.create(userId);
    const row = await rowFor(token);
    expect(row?.userId).toBe(userId);
    expect(Buffer.from(row!.tokenHash).toString("utf8")).not.toContain(token);
  });

  it("gives each session a different token", async () => {
    const [a, b] = await Promise.all([sessions.create(userId), sessions.create(userId)]);
    expect(a.token).not.toBe(b.token);
  });

  it("finds the user for a live token", async () => {
    const { token } = await sessions.create(userId);
    expect(await sessions.resolve(token)).toBe(userId);
  });

  it("rejects an unknown or empty token", async () => {
    expect(await sessions.resolve("not-a-real-token")).toBeNull();
    expect(await sessions.resolve("")).toBeNull();
  });

  it("rejects a session past its absolute limit and deletes it", async () => {
    const { token } = await sessions.create(userId);
    await db.session.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await sessions.resolve(token)).toBeNull();
    expect(await rowFor(token)).toBeNull();
  });

  it("rejects a session unused for more than 30 days and deletes it", async () => {
    const { token } = await sessions.create(userId);
    await db.session.updateMany({ data: { lastUsedAt: new Date(Date.now() - 31 * DAY_MS) } });
    expect(await sessions.resolve(token)).toBeNull();
    expect(await rowFor(token)).toBeNull();
  });

  it("keeps a session unused for just under 30 days", async () => {
    const { token } = await sessions.create(userId);
    await db.session.updateMany({ data: { lastUsedAt: new Date(Date.now() - 29 * DAY_MS) } });
    expect(await sessions.resolve(token)).toBe(userId);
  });

  it("renews the last-used time when it is a day or more old", async () => {
    const { token } = await sessions.create(userId);
    await db.session.updateMany({ data: { lastUsedAt: new Date(Date.now() - 2 * DAY_MS) } });
    await sessions.resolve(token);
    expect(Date.now() - (await rowFor(token))!.lastUsedAt.getTime()).toBeLessThan(DAY_MS / 2);
  });

  it("ends a session on revoke, and revoking an unknown token is harmless", async () => {
    const { token } = await sessions.create(userId);
    await sessions.revoke(token);
    expect(await sessions.resolve(token)).toBeNull();
    await expect(sessions.revoke("not-a-real-token")).resolves.toBeUndefined();
  });
});
