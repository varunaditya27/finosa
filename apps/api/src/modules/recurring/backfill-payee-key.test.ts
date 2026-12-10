import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPrismaClient } from "../../infrastructure/database/client.ts";
import { DEV_USER_ID, seedDatabase } from "../../infrastructure/database/seed.ts";
import { backfillPayeeKey } from "./backfill-payee-key.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || new URL(url).pathname !== "/finosa_test") {
  throw new Error("TEST_DATABASE_URL must point at the finosa_test database");
}

const db = createPrismaClient(url);
let accountId: string;

beforeAll(() => db.$connect());
afterAll(() => db.$disconnect());
beforeEach(async () => {
  await db.$executeRaw`TRUNCATE users CASCADE`;
  await seedDatabase(db);
  const account = await db.account.create({
    data: { userId: DEV_USER_ID, name: "Main", type: "bank", openingBalanceMinor: 0n, openingBalanceDate: new Date("2026-01-01") },
  });
  accountId = account.id;
  for (const description of ["NETFLIX COM 4421", "SPOTIFY 77", "ACT FIBERNET BLR", "BIGBASKET 12", "ZOMATO 9"]) {
    await db.transaction.create({
      data: { userId: DEV_USER_ID, accountId: account.id, kind: "expense", amountMinor: 100n, effectiveDate: new Date("2026-12-01"), description },
    });
  }
  // What a changed cleaning rule leaves behind: rows whose stored key no longer matches the text.
  await db.$executeRaw`UPDATE transactions SET payee_key = 'old rule'`;
});

const keys = async () =>
  (await db.$queryRaw<{ payee_key: string | null }[]>`SELECT payee_key FROM transactions ORDER BY description`).map((r) => r.payee_key);

describe("backfillPayeeKey", () => {
  it("recomputes every stale key and reports how many it changed", async () => {
    expect(await backfillPayeeKey(db, { batchSize: 100 })).toBe(5);
    expect(await keys()).toEqual(["act fibernet", "bigbasket", "netflix com", "spotify", "zomato"]);
  });

  it("covers every row when the batches are smaller than the table", async () => {
    expect(await backfillPayeeKey(db, { batchSize: 2 })).toBe(5);
    expect(await keys()).not.toContain("old rule");
  });

  it("changes nothing the second time", async () => {
    await backfillPayeeKey(db, { batchSize: 2 });
    expect(await backfillPayeeKey(db, { batchSize: 2 })).toBe(0);
  });

  it("leaves a transfer leg without a key", async () => {
    const other = await db.account.create({
      data: { userId: DEV_USER_ID, name: "Other", type: "bank", openingBalanceMinor: 0n, openingBalanceDate: new Date("2026-01-01") },
    });
    const transfer = await db.transfer.create({
      data: {
        userId: DEV_USER_ID,
        fromAccountId: accountId,
        toAccountId: other.id,
        amountMinor: 5n,
        effectiveDate: new Date("2026-12-01"),
        description: "Top up",
        idempotencyKey: "t1",
        legs: { create: [{ userId: DEV_USER_ID, accountId, kind: "transfer_out", amountMinor: 5n, effectiveDate: new Date("2026-12-01"), description: "Top up" }] },
      },
      include: { legs: true },
    });
    await db.$executeRaw`UPDATE transactions SET payee_key = 'old rule' WHERE id = ${transfer.legs[0]!.id}::uuid`;
    await backfillPayeeKey(db, { batchSize: 100 });
    const rows = await db.$queryRaw<{ payee_key: string | null }[]>`SELECT payee_key FROM transactions WHERE id = ${transfer.legs[0]!.id}::uuid`;
    expect(rows[0]!.payee_key).toBeNull();
  });
});
