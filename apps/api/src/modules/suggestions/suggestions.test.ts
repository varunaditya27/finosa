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
let accountId: string;
let foodId: string;
let transportId: string;
let salaryId: string;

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
  accountId = (
    await db.account.create({
      data: { userId: DEV_USER_ID, name: "Main", type: "bank", openingBalanceMinor: 0n, openingBalanceDate: new Date("2026-01-01") },
    })
  ).id;
  const category = async (name: string) => (await db.category.findFirstOrThrow({ where: { userId: DEV_USER_ID, name } })).id;
  foodId = await category("Food and groceries");
  transportId = await category("Transport");
  salaryId = await category("Salary");
});

const base = () => `${server.baseUrl}/api/v1/suggestions`;
const post = (id: string, action: string, body?: unknown) =>
  apiFetch(`${base()}/${id}/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

type Item = {
  id: string;
  transactionId: string;
  category: { id: string; name: string };
  confidence: number;
  reason: string;
  model: string;
  modelVersion: string;
  transaction: { kind: string; amountMinor: string; effectiveDate: string; description: string | null; merchant: string | null };
};
const list = async () => ((await (await apiFetch(base())).json()) as { items: Item[] }).items;

async function suggest(over: { categoryId?: string; userId?: string; accountId?: string; txStatus?: "posted" | "voided"; txCategoryId?: string; date?: string } = {}) {
  const tx = await db.transaction.create({
    data: {
      userId: over.userId ?? DEV_USER_ID,
      accountId: over.accountId ?? accountId,
      kind: "expense",
      amountMinor: 34200n,
      effectiveDate: new Date(over.date ?? "2026-12-01"),
      description: "UPI/SWIGGY/8841",
      status: over.txStatus ?? "posted",
      categoryId: over.txCategoryId,
    },
  });
  const suggestion = await db.categorySuggestion.create({
    data: {
      userId: over.userId ?? DEV_USER_ID,
      transactionId: tx.id,
      categoryId: over.categoryId ?? foodId,
      confidence: 0.6,
      reason: 'description contains "swiggy"',
      model: "rules",
      modelVersion: "1",
    },
  });
  return { tx, suggestion };
}
const categoryChangedEvents = () => db.outboxEvent.count({ where: { eventType: "category.changed.v1" } });
const reload = async (s: { tx: { id: string }; suggestion: { id: string } }) => ({
  tx: await db.transaction.findUniqueOrThrow({ where: { id: s.tx.id } }),
  suggestion: await db.categorySuggestion.findUniqueOrThrow({ where: { id: s.suggestion.id } }),
});

describe("GET /suggestions", () => {
  it("lists pending suggestions with the transaction they are about, kept apart from the facts", async () => {
    const s = await suggest();
    const res = await apiFetch(base());
    expect(res.status).toBe(200);
    expect(((await res.json()) as { items: unknown[] }).items).toEqual([
      {
        id: s.suggestion.id,
        transactionId: s.tx.id,
        category: { id: foodId, name: "Food and groceries" },
        confidence: 0.6,
        reason: 'description contains "swiggy"',
        model: "rules",
        modelVersion: "1",
        transaction: { kind: "expense", amountMinor: "34200", effectiveDate: "2026-12-01", description: "UPI/SWIGGY/8841", merchant: null },
      },
    ]);
  });

  it("hides resolved suggestions, and ones whose transaction was categorised by hand or voided", async () => {
    const resolved = await suggest();
    await db.categorySuggestion.update({ where: { id: resolved.suggestion.id }, data: { status: "dismissed", resolvedAt: new Date() } });
    await suggest({ txCategoryId: transportId });
    await suggest({ txStatus: "voided" });
    const visible = await suggest();
    expect((await list()).map((i) => i.id)).toEqual([visible.suggestion.id]);
  });

  it("shows the newest transactions first", async () => {
    const older = await suggest({ date: "2026-11-01" });
    const newer = await suggest({ date: "2026-12-05" });
    expect((await list()).map((i) => i.id)).toEqual([newer.suggestion.id, older.suggestion.id]);
  });

  it("shows nothing that belongs to another user", async () => {
    const other = await db.user.create({ data: {} });
    const theirAccount = await db.account.create({
      data: { userId: other.id, name: "Theirs", type: "bank", openingBalanceMinor: 0n, openingBalanceDate: new Date("2026-01-01") },
    });
    const theirFood = await db.category.create({ data: { userId: other.id, name: "Food", kind: "expense" } });
    await suggest({ userId: other.id, accountId: theirAccount.id, categoryId: theirFood.id });
    expect(await list()).toEqual([]);
  });
});

describe("POST /suggestions/:id/accept", () => {
  it("sets the category through the normal path and marks the suggestion accepted", async () => {
    const s = await suggest();
    const res = await post(s.suggestion.id, "accept");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: s.suggestion.id, status: "accepted", categoryId: foodId, chosenCategoryId: null });
    const after = await reload(s);
    expect(after.tx.categoryId).toBe(foodId);
    expect(after.suggestion).toMatchObject({ status: "accepted", chosenCategoryId: null });
    expect(after.suggestion.resolvedAt).not.toBeNull();
    expect(await categoryChangedEvents()).toBe(1);
  });

  it("answers 409 the second time and changes nothing", async () => {
    const s = await suggest();
    await post(s.suggestion.id, "accept");
    const again = await post(s.suggestion.id, "accept");
    expect(again.status).toBe(409);
    expect(await categoryChangedEvents()).toBe(1);
  });

  it("answers 409 when the transaction was categorised by hand meanwhile, and keeps the suggestion pending", async () => {
    const s = await suggest();
    await db.transaction.update({ where: { id: s.tx.id }, data: { categoryId: transportId } });
    expect((await post(s.suggestion.id, "accept")).status).toBe(409);
    const after = await reload(s);
    expect(after.tx.categoryId).toBe(transportId);
    expect(after.suggestion.status).toBe("pending");
    expect(await categoryChangedEvents()).toBe(0);
  });

  it("answers 409 and leaves the suggestion pending when the category change cannot be saved (voided transaction)", async () => {
    const s = await suggest({ txStatus: "voided" });
    expect((await post(s.suggestion.id, "accept")).status).toBe(409);
    expect((await reload(s)).suggestion.status).toBe("pending");
    expect(await categoryChangedEvents()).toBe(0);
  });

  it.each(["not-a-uuid", "0198f3a0-0000-7000-8000-000000000000"])("answers 404 for %s", async (id) => {
    expect((await post(id, "accept")).status).toBe(404);
  });

  it("answers 404 for another user's suggestion, the same as for a missing one", async () => {
    const other = await db.user.create({ data: {} });
    const theirAccount = await db.account.create({
      data: { userId: other.id, name: "Theirs", type: "bank", openingBalanceMinor: 0n, openingBalanceDate: new Date("2026-01-01") },
    });
    const theirFood = await db.category.create({ data: { userId: other.id, name: "Food", kind: "expense" } });
    const theirs = await suggest({ userId: other.id, accountId: theirAccount.id, categoryId: theirFood.id });
    expect((await post(theirs.suggestion.id, "accept")).status).toBe(404);
    expect((await reload(theirs)).suggestion.status).toBe("pending");
  });
});

describe("POST /suggestions/:id/correct", () => {
  it("sets the user's category, keeps the original guess, and marks the suggestion corrected", async () => {
    const s = await suggest();
    const res = await post(s.suggestion.id, "correct", { categoryId: transportId });
    expect(res.status).toBe(200);
    const after = await reload(s);
    expect(after.tx.categoryId).toBe(transportId);
    expect(after.suggestion).toMatchObject({ status: "corrected", categoryId: foodId, chosenCategoryId: transportId });
    expect(await categoryChangedEvents()).toBe(1);
  });

  it("rejects a category of the wrong kind or an unknown one, and changes nothing", async () => {
    const s = await suggest();
    expect((await post(s.suggestion.id, "correct", { categoryId: salaryId })).status).toBe(422);
    expect((await post(s.suggestion.id, "correct", { categoryId: "0198f3a0-0000-7000-8000-000000000000" })).status).toBe(422);
    const after = await reload(s);
    expect(after.tx.categoryId).toBeNull();
    expect(after.suggestion.status).toBe("pending");
  });

  it("requires a category id", async () => {
    const s = await suggest();
    expect((await post(s.suggestion.id, "correct", {})).status).toBe(422);
    expect((await post(s.suggestion.id, "correct", { categoryId: null })).status).toBe(422);
  });

  it("answers 409 once the suggestion is resolved", async () => {
    const s = await suggest();
    await post(s.suggestion.id, "accept");
    expect((await post(s.suggestion.id, "correct", { categoryId: transportId })).status).toBe(409);
  });
});

describe("POST /suggestions/:id/dismiss", () => {
  it("marks the suggestion dismissed and leaves the transaction uncategorised", async () => {
    const s = await suggest();
    const res = await post(s.suggestion.id, "dismiss");
    expect(res.status).toBe(200);
    const after = await reload(s);
    expect(after.tx.categoryId).toBeNull();
    expect(after.suggestion.status).toBe("dismissed");
    expect(after.suggestion.resolvedAt).not.toBeNull();
    expect(await categoryChangedEvents()).toBe(0);
  });

  it("cannot be followed by an accept", async () => {
    const s = await suggest();
    await post(s.suggestion.id, "dismiss");
    expect((await post(s.suggestion.id, "accept")).status).toBe(409);
    expect((await reload(s)).tx.categoryId).toBeNull();
  });
});

describe("two requests at the same moment", () => {
  it("lets exactly one of two simultaneous accepts win", async () => {
    const s = await suggest();
    const statuses = (await Promise.all([post(s.suggestion.id, "accept"), post(s.suggestion.id, "accept")])).map((r) => r.status);
    expect(statuses.sort()).toEqual([200, 409]);
    expect(await categoryChangedEvents()).toBe(1);
  });

  it("does not overwrite a category the user set by hand while the accept was waiting", async () => {
    const s = await suggest();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    // The manual change is saved but not committed yet, so the accept has to wait for it.
    const manual = db.$transaction(async (tx) => {
      await tx.transaction.update({ where: { id: s.tx.id }, data: { categoryId: transportId } });
      await gate;
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const accept = post(s.suggestion.id, "accept");
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    await manual;

    expect((await accept).status).toBe(409);
    const after = await reload(s);
    expect(after.tx.categoryId).toBe(transportId);
    expect(after.suggestion.status).toBe("pending");
    expect(await categoryChangedEvents()).toBe(0);
  });
});
