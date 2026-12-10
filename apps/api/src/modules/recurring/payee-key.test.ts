import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPrismaClient } from "../../infrastructure/database/client.ts";
import { DEV_USER_ID, seedDatabase } from "../../infrastructure/database/seed.ts";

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
  accountId = (
    await db.account.create({
      data: { userId: DEV_USER_ID, name: "Main", type: "bank", openingBalanceMinor: 0n, openingBalanceDate: new Date("2026-01-01") },
    })
  ).id;
});

const clean = async (merchant: string | null, description: string | null) =>
  (await db.$queryRaw<{ k: string | null }[]>`SELECT clean_payee(${merchant}::text, ${description}::text) AS k`)[0]!.k;

describe("clean_payee: what a payee is reduced to", () => {
  it.each<[string, string | null, string | null, string | null]>([
    ["drops digits and city words", null, "NETFLIX COM 4421 MUMBAI", "netflix com"],
    ["ignores case and punctuation", null, "Netflix.com 7710", "netflix com"],
    ["drops payment-method words", null, "POS 4412 BIGBASKET BANGALORE", "bigbasket"],
    ["keeps the free text after a UPI id (a known limit)", null, "UPI/SWIGGY/8841/dinner", "swiggy dinner"],
    ["keeps a city word that sits inside a longer word", null, "PUNEETH STORES", "puneeth stores"],
    ["drops a city word in the middle of a name", null, "Sharma Pune Sweets", "sharma sweets"],
    ["prefers the merchant over the description", "Landlord Mr Rao", "Rent for December", "landlord mr rao"],
    ["falls back to the description when the merchant is blank", "   ", "ACT FIBERNET BLR", "act fibernet"],
    ["gives nothing for digits only", null, "4421 / 77", null],
    ["gives nothing for only noise words", null, "UPI POS 4421", null],
    ["gives nothing for no text", null, null, null],
  ])("%s", async (_name, merchant, description, expected) => {
    expect(await clean(merchant, description)).toBe(expected);
  });

  it("keeps the same payee under the same key across months", async () => {
    expect(await clean(null, "NETFLIX COM 4421 MUMBAI")).toBe(await clean(null, "NETFLIX.COM 9930 DELHI"));
  });
});

describe("transactions.payee_key", () => {
  const key = async (id: string) =>
    (await db.$queryRaw<{ payee_key: string | null }[]>`SELECT payee_key FROM transactions WHERE id = ${id}::uuid`)[0]!.payee_key;
  const add = (kind: "income" | "expense", description: string | null, extra: { merchant?: string } = {}) =>
    db.transaction.create({
      data: { userId: DEV_USER_ID, accountId, kind, amountMinor: 64900n, effectiveDate: new Date("2026-12-01"), description, ...extra },
    });

  it("is filled in by the database for an expense and for income", async () => {
    expect(await key((await add("expense", "NETFLIX COM 4421 MUMBAI")).id)).toBe("netflix com");
    expect(await key((await add("income", "ACME PAYROLL DEC")).id)).toBe("acme payroll dec");
  });

  it("ignores a key written on insert and computes its own", async () => {
    const tx = await db.transaction.create({
      data: { userId: DEV_USER_ID, accountId, kind: "expense", amountMinor: 100n, effectiveDate: new Date("2026-12-01"), description: "NETFLIX COM 4421", payeeKey: "forged" },
    });
    expect(await key(tx.id)).toBe("netflix com");
  });

  it("is empty when there is no usable text", async () => {
    expect(await key((await add("expense", null)).id)).toBeNull();
  });

  it("follows the text when it changes", async () => {
    const tx = await add("expense", "NETFLIX COM 4421");
    await db.transaction.update({ where: { id: tx.id }, data: { description: "SPOTIFY 77" } });
    expect(await key(tx.id)).toBe("spotify");
  });

  it("is empty for both legs of a transfer", async () => {
    const other = await db.account.create({
      data: { userId: DEV_USER_ID, name: "Other", type: "bank", openingBalanceMinor: 0n, openingBalanceDate: new Date("2026-01-01") },
    });
    const transfer = await db.transfer.create({
      data: {
        userId: DEV_USER_ID,
        fromAccountId: accountId,
        toAccountId: other.id,
        amountMinor: 5000n,
        effectiveDate: new Date("2026-12-01"),
        description: "Savings top up",
        idempotencyKey: "t1",
        legs: {
          create: [
            { userId: DEV_USER_ID, accountId, kind: "transfer_out", amountMinor: 5000n, effectiveDate: new Date("2026-12-01"), description: "Savings top up" },
            { userId: DEV_USER_ID, accountId: other.id, kind: "transfer_in", amountMinor: 5000n, effectiveDate: new Date("2026-12-01"), description: "Savings top up" },
          ],
        },
      },
      include: { legs: true },
    });
    for (const leg of transfer.legs) expect(await key(leg.id)).toBeNull();
  });
});
