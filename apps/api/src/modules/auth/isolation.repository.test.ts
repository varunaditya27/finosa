import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPrismaClient } from "../../infrastructure/database/client.ts";
import { seedDatabase } from "../../infrastructure/database/seed.ts";
import { createImportRepository } from "../imports/imports.repository.ts";
import { createTransactionRepository } from "../transactions/transactions.repository.ts";

// The services check ownership before calling the repositories. These tests call the repositories directly,
// so the user condition inside each query is proved on its own and not only through the service in front of it.

const url = process.env.TEST_DATABASE_URL;
if (!url || new URL(url).pathname !== "/finosa_test") {
  throw new Error("TEST_DATABASE_URL must point at the finosa_test database");
}

const db = createPrismaClient(url);
const transactions = createTransactionRepository(db);
const imports = createImportRepository(db);

let ashaId: string;
let raviId: string;
let accountId: string;
let categoryId: string;
let transactionId: string;

beforeAll(() => db.$connect());
afterAll(() => db.$disconnect());
beforeEach(async () => {
  await db.$executeRaw`TRUNCATE users, outbox_events CASCADE`;
  await seedDatabase(db);
  ashaId = (await db.user.create({ data: { email: "asha@example.com", passwordHash: "x" } })).id;
  raviId = (await db.user.create({ data: { email: "ravi@example.com", passwordHash: "x" } })).id;
  accountId = (
    await db.account.create({
      data: { userId: ashaId, name: "Main", type: "bank", openingBalanceMinor: 0n, openingBalanceDate: new Date("2026-01-01") },
    })
  ).id;
  categoryId = (await db.category.create({ data: { userId: ashaId, name: "Food", kind: "expense" } })).id;
  transactionId = (
    await db.transaction.create({
      data: { userId: ashaId, accountId, kind: "expense", amountMinor: 100n, effectiveDate: new Date("2026-03-10"), categoryId },
    })
  ).id;
});

describe("a user's queries cannot touch another user's rows", () => {
  it("setting a category", async () => {
    expect(await transactions.updateCategory(raviId, transactionId, null)).toBeNull();
    expect((await db.transaction.findUniqueOrThrow({ where: { id: transactionId } })).categoryId).toBe(categoryId);
  });

  it("replacing a transaction", async () => {
    const input = { accountId, kind: "expense" as const, amountMinor: 5n, effectiveDate: "2026-03-10", description: null, categoryId: null };
    expect(await transactions.replace(raviId, "key-1", transactionId, input)).toBe("not-posted");
    expect((await db.transaction.findUniqueOrThrow({ where: { id: transactionId } })).status).toBe("posted");
    expect(await db.transaction.count()).toBe(1);
  });

  it("finding existing transactions for an import", async () => {
    const range = { from: "2026-01-01", to: "2026-12-31" };
    expect(await imports.findExisting(ashaId, accountId, range, [])).toHaveLength(1);
    expect(await imports.findExisting(raviId, accountId, range, [])).toEqual([]);
  });

  it("finding an earlier import of the same file", async () => {
    await db.importBatch.create({
      data: {
        userId: ashaId, accountId, fileChecksum: "abc", rowCount: 1, importedCount: 1, skippedCount: 0,
        duplicateCount: 0, failedCount: 0, idempotencyKey: "k1",
      },
    });
    expect(await imports.findBatchByChecksum(ashaId, accountId, "abc")).not.toBeNull();
    expect(await imports.findBatchByChecksum(raviId, accountId, "abc")).toBeNull();
  });
});
