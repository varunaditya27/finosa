import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
if (!url || new URL(url).pathname !== "/finosa_test") {
  throw new Error("TEST_DATABASE_URL must point at the finosa_test database");
}

const pool = new pg.Pool({ connectionString: url });

const CHECK_VIOLATION = "23514";
const UNIQUE_VIOLATION = "23505";
const FOREIGN_KEY_VIOLATION = "23503";
const RESTRICT_VIOLATION = "23001";
const INVALID_ENUM_VALUE = "22P02";

async function insertUser() {
  const { rows } = await pool.query("INSERT INTO users DEFAULT VALUES RETURNING id");
  return rows[0].id as string;
}

async function insertAccount(userId: string, type = "bank") {
  const { rows } = await pool.query(
    `INSERT INTO accounts (user_id, name, type, opening_balance_minor, opening_balance_date)
     VALUES ($1, 'Main', $2, 0, '2026-01-01') RETURNING id`,
    [userId, type],
  );
  return rows[0].id as string;
}

function insertTransaction(
  userId: string,
  accountId: string,
  fields: { kind?: string; amount?: number; status?: string; key?: string | null } = {},
) {
  return pool.query(
    `INSERT INTO transactions (user_id, account_id, kind, amount_minor, status, effective_date, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, '2026-01-15', $6)`,
    [userId, accountId, fields.kind ?? "expense", fields.amount ?? 100, fields.status ?? "posted", fields.key ?? null],
  );
}

beforeAll(() => pool.query("SELECT 1"));
beforeEach(() => pool.query("TRUNCATE users CASCADE"));
afterAll(() => pool.end());

describe("the database refuses bad rows", () => {
  it.each([0, -5])("a transaction amount of %i", async (amount) => {
    const user = await insertUser();
    const account = await insertAccount(user);
    await expect(insertTransaction(user, account, { amount })).rejects.toMatchObject({ code: CHECK_VIOLATION });
  });

  it("a second transaction with the same idempotency key for one user", async () => {
    const user = await insertUser();
    const account = await insertAccount(user);
    await insertTransaction(user, account, { key: "k1" });
    await expect(insertTransaction(user, account, { key: "k1" })).rejects.toMatchObject({ code: UNIQUE_VIOLATION });
  });

  it("an unknown transaction kind", async () => {
    const user = await insertUser();
    const account = await insertAccount(user);
    await expect(insertTransaction(user, account, { kind: "gift" })).rejects.toMatchObject({ code: INVALID_ENUM_VALUE });
  });

  it("an unknown transaction status", async () => {
    const user = await insertUser();
    const account = await insertAccount(user);
    await expect(insertTransaction(user, account, { status: "lost" })).rejects.toMatchObject({ code: INVALID_ENUM_VALUE });
  });

  it("an unknown account type", async () => {
    const user = await insertUser();
    await expect(insertAccount(user, "crypto")).rejects.toMatchObject({ code: INVALID_ENUM_VALUE });
  });

  it("an account for a user that does not exist", async () => {
    await expect(insertAccount(randomUUID())).rejects.toMatchObject({ code: FOREIGN_KEY_VIOLATION });
  });

  it("a transaction for an account that does not exist", async () => {
    const user = await insertUser();
    await expect(insertTransaction(user, randomUUID())).rejects.toMatchObject({ code: FOREIGN_KEY_VIOLATION });
  });

  it("deleting a transaction that another transaction replaces", async () => {
    const user = await insertUser();
    const account = await insertAccount(user);
    const { rows } = await pool.query(
      `INSERT INTO transactions (user_id, account_id, kind, amount_minor, status, effective_date)
       VALUES ($1, $2, 'expense', 100, 'voided', '2026-01-15') RETURNING id`,
      [user, account],
    );
    await pool.query(
      `INSERT INTO transactions (user_id, account_id, kind, amount_minor, effective_date, replaces_id)
       VALUES ($1, $2, 'expense', 120, '2026-01-15', $3)`,
      [user, account, rows[0].id],
    );
    await expect(pool.query("DELETE FROM transactions WHERE id = $1", [rows[0].id])).rejects.toMatchObject({
      code: RESTRICT_VIOLATION,
    });
  });
});

describe("the database accepts valid rows", () => {
  it("the same idempotency key for two different users", async () => {
    const [userA, userB] = [await insertUser(), await insertUser()];
    await insertTransaction(userA, await insertAccount(userA), { key: "k1" });
    await insertTransaction(userB, await insertAccount(userB), { key: "k1" });
  });

  it("many transactions without an idempotency key for one user", async () => {
    const user = await insertUser();
    const account = await insertAccount(user);
    await insertTransaction(user, account);
    await insertTransaction(user, account);
  });
});
