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

function insertBatch(userId: string, accountId: string, key: string = randomUUID()) {
  return pool.query(
    `INSERT INTO import_batches
       (user_id, account_id, file_checksum, row_count, imported_count, skipped_count, duplicate_count, failed_count, idempotency_key)
     VALUES ($1, $2, 'abc123', 10, 8, 1, 1, 0, $3) RETURNING id`,
    [userId, accountId, key],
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

describe("imports", () => {
  it("a transaction is manual unless said otherwise", async () => {
    const user = await insertUser();
    const account = await insertAccount(user);
    await insertTransaction(user, account);
    const { rows } = await pool.query("SELECT origin, import_batch_id FROM transactions");
    expect(rows[0]).toEqual({ origin: "manual", import_batch_id: null });
  });

  it("an unknown transaction origin", async () => {
    const user = await insertUser();
    const account = await insertAccount(user);
    await expect(
      pool.query(
        `INSERT INTO transactions (user_id, account_id, kind, amount_minor, effective_date, origin)
         VALUES ($1, $2, 'expense', 100, '2026-01-15', 'telepathy')`,
        [user, account],
      ),
    ).rejects.toMatchObject({ code: INVALID_ENUM_VALUE });
  });

  it("a transaction that points at an import batch that does not exist", async () => {
    const user = await insertUser();
    const account = await insertAccount(user);
    await expect(
      pool.query(
        `INSERT INTO transactions (user_id, account_id, kind, amount_minor, effective_date, origin, import_batch_id)
         VALUES ($1, $2, 'expense', 100, '2026-01-15', 'csv', $3)`,
        [user, account, randomUUID()],
      ),
    ).rejects.toMatchObject({ code: FOREIGN_KEY_VIOLATION });
  });

  it("an import batch for an account that does not exist", async () => {
    const user = await insertUser();
    await expect(insertBatch(user, randomUUID())).rejects.toMatchObject({ code: FOREIGN_KEY_VIOLATION });
  });

  it("a second import batch with the same idempotency key for one user", async () => {
    const user = await insertUser();
    const account = await insertAccount(user);
    await insertBatch(user, account, "k1");
    await expect(insertBatch(user, account, "k1")).rejects.toMatchObject({ code: UNIQUE_VIOLATION });
  });

  it("the same idempotency key on import batches of two different users", async () => {
    const [userA, userB] = [await insertUser(), await insertUser()];
    await insertBatch(userA, await insertAccount(userA), "k1");
    await insertBatch(userB, await insertAccount(userB), "k1");
  });

  it("two rows of one batch with the same reference and the same values", async () => {
    const user = await insertUser();
    const account = await insertAccount(user);
    const { rows } = await insertBatch(user, account);
    const insertRow = (row: number) =>
      pool.query(
        `INSERT INTO transactions
           (user_id, account_id, kind, amount_minor, effective_date, description, origin, import_batch_id, source_reference, source_row)
         VALUES ($1, $2, 'expense', 4000, '2026-01-15', 'Tea', 'csv', $3, 'REF1', $4)`,
        [user, account, rows[0].id, row],
      );
    await insertRow(1);
    await insertRow(2);
  });

  it("deleting an import batch that still has transactions", async () => {
    const user = await insertUser();
    const account = await insertAccount(user);
    const { rows } = await insertBatch(user, account);
    await pool.query(
      `INSERT INTO transactions (user_id, account_id, kind, amount_minor, effective_date, origin, import_batch_id)
       VALUES ($1, $2, 'expense', 100, '2026-01-15', 'csv', $3)`,
      [user, account, rows[0].id],
    );
    await expect(pool.query("DELETE FROM import_batches WHERE id = $1", [rows[0].id])).rejects.toMatchObject({
      code: RESTRICT_VIOLATION,
    });
  });
});

describe("transfers", () => {
  async function insertTransfer(userId: string, from: string, to: string, amount = 500, key: string = randomUUID()) {
    const { rows } = await pool.query(
      `INSERT INTO transfers (user_id, from_account_id, to_account_id, amount_minor, effective_date, idempotency_key)
       VALUES ($1, $2, $3, $4, '2026-01-15', $5) RETURNING id`,
      [userId, from, to, amount, key],
    );
    return rows[0].id as string;
  }

  function insertLeg(userId: string, accountId: string, transferId: string | null, kind: string, categoryId: string | null = null) {
    return pool.query(
      `INSERT INTO transactions (user_id, account_id, kind, amount_minor, effective_date, transfer_id, category_id)
       VALUES ($1, $2, $3, 500, '2026-01-15', $4, $5)`,
      [userId, accountId, kind, transferId, categoryId],
    );
  }

  async function setup() {
    const userId = await insertUser();
    const from = await insertAccount(userId);
    const to = await insertAccount(userId);
    return { userId, from, to, transferId: await insertTransfer(userId, from, to) };
  }

  it("accepts a transfer with one leg in each account", async () => {
    const { userId, from, to, transferId } = await setup();
    await insertLeg(userId, from, transferId, "transfer_out");
    await insertLeg(userId, to, transferId, "transfer_in");
  });

  it("refuses a transfer from an account to itself", async () => {
    const userId = await insertUser();
    const account = await insertAccount(userId);
    await expect(insertTransfer(userId, account, account)).rejects.toMatchObject({ code: CHECK_VIOLATION });
  });

  it("refuses a transfer of zero", async () => {
    const userId = await insertUser();
    await expect(insertTransfer(userId, await insertAccount(userId), await insertAccount(userId), 0)).rejects.toMatchObject({
      code: CHECK_VIOLATION,
    });
  });

  it("refuses a transfer leg that points at no transfer", async () => {
    const userId = await insertUser();
    await expect(insertLeg(userId, await insertAccount(userId), null, "transfer_in")).rejects.toMatchObject({ code: CHECK_VIOLATION });
  });

  it("refuses an income or expense that points at a transfer", async () => {
    const { userId, from, transferId } = await setup();
    await expect(insertLeg(userId, from, transferId, "expense")).rejects.toMatchObject({ code: CHECK_VIOLATION });
  });

  it("refuses a transfer leg with a category", async () => {
    const { userId, from, transferId } = await setup();
    const { rows } = await pool.query("INSERT INTO categories (user_id, name, kind) VALUES ($1, 'Food', 'expense') RETURNING id", [userId]);
    await expect(insertLeg(userId, from, transferId, "transfer_out", rows[0].id)).rejects.toMatchObject({ code: CHECK_VIOLATION });
  });

  it("refuses a second leg of the same kind for one transfer", async () => {
    const { userId, from, to, transferId } = await setup();
    await insertLeg(userId, from, transferId, "transfer_out");
    await expect(insertLeg(userId, to, transferId, "transfer_out")).rejects.toMatchObject({ code: UNIQUE_VIOLATION });
  });

  it("refuses a second transfer with the same idempotency key for one user", async () => {
    const { userId, from, to } = await setup();
    await insertTransfer(userId, from, to, 500, "same");
    await expect(insertTransfer(userId, from, to, 500, "same")).rejects.toMatchObject({ code: UNIQUE_VIOLATION });
  });

  it("refuses deleting a transfer that still has legs", async () => {
    const { userId, from, transferId } = await setup();
    await insertLeg(userId, from, transferId, "transfer_out");
    await expect(pool.query("DELETE FROM transfers WHERE id = $1", [transferId])).rejects.toMatchObject({ code: RESTRICT_VIOLATION });
  });
});
