import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../app.ts";
import { createPrismaClient } from "../../infrastructure/database/client.ts";
import type { Prisma } from "../../infrastructure/database/generated/client.ts";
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
afterAll(async () => {
  await server.close();
  await db.$disconnect();
});
beforeEach(async () => {
  await db.$executeRaw`TRUNCATE users, outbox_events CASCADE`;
  await seedDatabase(db);
  await signInDevUser(db);
});

const base = () => `${server.baseUrl}/api/v1/recurring`;
const post = (id: string, action: string) => apiFetch(`${base()}/${id}/${action}`, { method: "POST" });

type Item = { id: string; label: string; status: string; nextExpectedDate: string };
const list = async (query = "") => {
  const res = await apiFetch(`${base()}${query}`);
  return { status: res.status, items: ((await res.json()) as { items: Item[] }).items };
};

const add = (over: Partial<Prisma.RecurringCandidateUncheckedCreateInput> = {}) =>
  db.recurringCandidate.create({
    data: {
      userId: DEV_USER_ID,
      kind: "expense",
      payeeKey: "netflix com",
      label: "NETFLIX COM 4421 MUMBAI",
      frequency: "monthly",
      typicalAmountMinor: 64900n,
      lastDate: new Date("2026-11-14"),
      nextExpectedDate: new Date("2026-12-14"),
      occurrences: 3,
      confidence: 0.6,
      reason: "3 payments, gaps of 30 and 31 days, amounts within 10% of the middle amount",
      model: "rules",
      modelVersion: "1",
      ...over,
    },
  });

describe("GET /recurring", () => {
  it("lists pending candidates with the figures as text, kept apart from the ledger", async () => {
    const c = await add();
    const res = await apiFetch(base());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      items: [
        {
          id: c.id,
          kind: "expense",
          label: "NETFLIX COM 4421 MUMBAI",
          frequency: "monthly",
          typicalAmountMinor: "64900",
          lastDate: "2026-11-14",
          nextExpectedDate: "2026-12-14",
          occurrences: 3,
          confidence: 0.6,
          reason: "3 payments, gaps of 30 and 31 days, amounts within 10% of the middle amount",
          model: "rules",
          modelVersion: "1",
          status: "pending",
        },
      ],
    });
  });

  it("puts the payment due soonest first", async () => {
    const later = await add({ payeeKey: "rent", label: "RENT", nextExpectedDate: new Date("2027-01-01") });
    const sooner = await add({ payeeKey: "spotify", label: "SPOTIFY", nextExpectedDate: new Date("2026-12-05") });
    expect((await list()).items.map((i) => i.id)).toEqual([sooner.id, later.id]);
  });

  it("shows pending ones by default and the confirmed ones when asked", async () => {
    await add({ payeeKey: "a", label: "A" });
    await add({ payeeKey: "b", label: "B", status: "confirmed", resolvedAt: new Date() });
    await add({ payeeKey: "c", label: "C", status: "dismissed", resolvedAt: new Date() });
    expect((await list()).items.map((i) => i.label)).toEqual(["A"]);
    expect((await list("?status=confirmed")).items.map((i) => i.label)).toEqual(["B"]);
  });

  it("rejects a status it does not know", async () => {
    expect((await list("?status=dismissed")).status).toBe(422);
    expect((await list("?status=whatever")).status).toBe(422);
  });

  it("shows nothing that belongs to another user", async () => {
    const other = await db.user.create({ data: {} });
    await add({ userId: other.id });
    expect((await list()).items).toEqual([]);
  });
});

describe("POST /recurring/:id/confirm and /dismiss", () => {
  it("confirms a pending candidate and records when", async () => {
    const c = await add();
    const res = await post(c.id, "confirm");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: c.id, status: "confirmed" });
    const after = await db.recurringCandidate.findUniqueOrThrow({ where: { id: c.id } });
    expect(after.status).toBe("confirmed");
    expect(after.resolvedAt).not.toBeNull();
  });

  it("dismisses a pending candidate and records when", async () => {
    const c = await add();
    const res = await post(c.id, "dismiss");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "dismissed" });
    expect((await db.recurringCandidate.findUniqueOrThrow({ where: { id: c.id } })).resolvedAt).not.toBeNull();
  });

  it("answers 409 once resolved, whichever way, and changes nothing", async () => {
    const c = await add();
    await post(c.id, "confirm");
    const before = await db.recurringCandidate.findUniqueOrThrow({ where: { id: c.id } });
    expect((await post(c.id, "confirm")).status).toBe(409);
    expect((await post(c.id, "dismiss")).status).toBe(409);
    expect(await db.recurringCandidate.findUniqueOrThrow({ where: { id: c.id } })).toEqual(before);
  });

  it("lets exactly one of two simultaneous requests win", async () => {
    const c = await add();
    const statuses = (await Promise.all([post(c.id, "confirm"), post(c.id, "dismiss")])).map((r) => r.status);
    expect(statuses.sort()).toEqual([200, 409]);
  });

  it("writes no event and changes no transaction: it is not a ledger fact", async () => {
    const c = await add();
    await post(c.id, "confirm");
    expect(await db.outboxEvent.count()).toBe(0);
    expect(await db.transaction.count()).toBe(0);
  });

  it.each(["not-a-uuid", "0198f3a0-0000-7000-8000-000000000000"])("answers 404 for %s", async (id) => {
    expect((await post(id, "confirm")).status).toBe(404);
  });

  it("answers 404 for another user's candidate, the same as for a missing one, and leaves it pending", async () => {
    const other = await db.user.create({ data: {} });
    const theirs = await add({ userId: other.id });
    expect((await post(theirs.id, "confirm")).status).toBe(404);
    expect((await db.recurringCandidate.findUniqueOrThrow({ where: { id: theirs.id } })).status).toBe("pending");
  });
});
