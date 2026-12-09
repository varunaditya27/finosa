import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPrismaClient } from "../../infrastructure/database/client.ts";
import { DEV_USER_ID, seedDatabase } from "../../infrastructure/database/seed.ts";
import { createAccountRepository } from "../accounts/accounts.repository.ts";
import { createAccountService } from "../accounts/accounts.service.ts";
import { IMPORT_COMPLETED } from "./imports.events.ts";
import { createImportRepository } from "./imports.repository.ts";
import { createImportService } from "./imports.service.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || new URL(url).pathname !== "/finosa_test") {
  throw new Error("TEST_DATABASE_URL must point at the finosa_test database");
}

const db = createPrismaClient(url);
let accountId: string;

const service = () =>
  createImportService({ imports: createImportRepository(db), accounts: createAccountService(createAccountRepository(db)) });
const CSV = ["date,description,amount,direction,reference", "2026-11-30,Tea,40,expense,", "2026-12-02,Salary,5000,income,"].join("\n");
const input = (over = {}) => ({ accountId, csv: CSV, keepLines: [2, 3], ...over });

beforeAll(() => db.$connect());
afterAll(() => db.$disconnect());
beforeEach(async () => {
  await db.$executeRaw`TRUNCATE users, outbox_events CASCADE`;
  await seedDatabase(db);
  accountId = (
    await db.account.create({
      data: { userId: DEV_USER_ID, name: "Main", type: "bank", openingBalanceMinor: 0n, openingBalanceDate: new Date("2026-01-01") },
    })
  ).id;
});

describe("committing an import writes an outbox row", () => {
  it("saves one pending import.completed event beside the batch, carrying ids only", async () => {
    const batch = await service().commit(DEV_USER_ID, "k1", input());
    const rows = await db.outboxEvent.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ eventType: IMPORT_COMPLETED, aggregateId: batch.id, status: "pending", attempts: 0 });
    expect(rows[0]!.payload).toMatchObject({
      eventId: rows[0]!.id,
      eventType: IMPORT_COMPLETED,
      schemaVersion: 1,
      aggregateId: batch.id,
      payload: { batchId: batch.id, userId: DEV_USER_ID, accountId },
    });
    expect(Object.keys((rows[0]!.payload as { payload: object }).payload).sort()).toEqual(["accountId", "batchId", "userId"]);
  });

  it("writes no second row when the same commit is replayed", async () => {
    await service().commit(DEV_USER_ID, "k1", input());
    await service().commit(DEV_USER_ID, "k1", input());
    expect(await db.outboxEvent.count()).toBe(1);
  });

  it("writes one row when several commits with the same key race", async () => {
    const results = await Promise.all(Array.from({ length: 5 }, () => service().commit(DEV_USER_ID, "k1", input())));
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    expect(await db.importBatch.count()).toBe(1);
    expect(await db.outboxEvent.count()).toBe(1);
  });

  it("writes no row when nothing is imported, because no total changes", async () => {
    await service().commit(DEV_USER_ID, "k1", input({ keepLines: [] }));
    expect(await db.importBatch.count()).toBe(1);
    expect(await db.outboxEvent.count()).toBe(0);
  });

  it("writes no row for a commit that is refused", async () => {
    await expect(service().commit(DEV_USER_ID, "k1", input({ keepLines: [1] }))).rejects.toThrow();
    await expect(service().commit(DEV_USER_ID, "k2", input({ accountId: crypto.randomUUID() }))).rejects.toThrow();
    expect(await db.outboxEvent.count()).toBe(0);
  });

  it("saves neither the batch nor its rows nor an event when the outbox insert fails", async () => {
    await db.$executeRawUnsafe(`
      CREATE FUNCTION fail_outbox() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'outbox down'; END $$;
      CREATE TRIGGER fail_outbox BEFORE INSERT ON outbox_events FOR EACH ROW EXECUTE FUNCTION fail_outbox();
    `);
    try {
      await expect(service().commit(DEV_USER_ID, "k1", input())).rejects.toThrow();
    } finally {
      await db.$executeRawUnsafe("DROP TRIGGER fail_outbox ON outbox_events; DROP FUNCTION fail_outbox();");
    }
    expect(await db.importBatch.count()).toBe(0);
    expect(await db.transaction.count()).toBe(0);
    expect(await db.outboxEvent.count()).toBe(0);
  });
});
