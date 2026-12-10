import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPrismaClient } from "../../infrastructure/database/client.ts";
import type { Prisma } from "../../infrastructure/database/generated/client.ts";
import { DEV_USER_ID, seedDatabase } from "../../infrastructure/database/seed.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || new URL(url).pathname !== "/finosa_test") {
  throw new Error("TEST_DATABASE_URL must point at the finosa_test database");
}

const db = createPrismaClient(url);

beforeAll(() => db.$connect());
afterAll(() => db.$disconnect());
beforeEach(async () => {
  await db.$executeRaw`TRUNCATE users CASCADE`;
  await seedDatabase(db);
});

type Candidate = Prisma.RecurringCandidateUncheckedCreateInput;
const valid = (over: Partial<Candidate> = {}): Candidate => ({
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
  reason: "3 payments",
  model: "rules",
  modelVersion: "1",
  ...over,
});

describe("recurring_candidates rules held by the database", () => {
  it("stores a pending candidate with no resolution", async () => {
    const row = await db.recurringCandidate.create({ data: valid() });
    expect(row).toMatchObject({ status: "pending", resolvedAt: null });
  });

  it("allows one candidate per user, direction and payee", async () => {
    await db.recurringCandidate.create({ data: valid() });
    await expect(db.recurringCandidate.create({ data: valid() })).rejects.toMatchObject({ code: "P2002" });
    await expect(db.recurringCandidate.create({ data: valid({ kind: "income" }) })).resolves.toBeDefined();
    await expect(db.recurringCandidate.create({ data: valid({ payeeKey: "spotify" }) })).resolves.toBeDefined();
  });

  it.each([
    ["a transfer direction", { kind: "transfer_out" as const }],
    ["a confidence above 1", { confidence: 1.01 }],
    ["a confidence below 0", { confidence: -0.1 }],
    ["a zero amount", { typicalAmountMinor: 0n }],
    ["no occurrences", { occurrences: 0 }],
    ["a resolution time on a pending row", { resolvedAt: new Date() }],
    ["a confirmed row with no resolution time", { status: "confirmed" as const }],
    ["a dismissed row with no resolution time", { status: "dismissed" as const }],
  ])("rejects %s", async (_name, over) => {
    await expect(db.recurringCandidate.create({ data: valid(over) })).rejects.toBeDefined();
  });

  it("accepts a confirmed row that has a resolution time", async () => {
    await expect(db.recurringCandidate.create({ data: valid({ status: "confirmed", resolvedAt: new Date() }) })).resolves.toBeDefined();
  });
});
