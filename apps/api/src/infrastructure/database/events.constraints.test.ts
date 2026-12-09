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
const INVALID_ENUM_VALUE = "22P02";

async function insertUser() {
  const { rows } = await pool.query("INSERT INTO users DEFAULT VALUES RETURNING id");
  return rows[0].id as string;
}

async function insertAccount(userId: string) {
  const { rows } = await pool.query(
    `INSERT INTO accounts (user_id, name, type, opening_balance_minor, opening_balance_date)
     VALUES ($1, 'Main', 'bank', 0, '2026-01-01') RETURNING id`,
    [userId],
  );
  return rows[0].id as string;
}

function insertOutbox(fields: { status?: string; attempts?: number } = {}) {
  return pool.query(
    `INSERT INTO outbox_events (event_type, aggregate_id, payload, status, attempts)
     VALUES ('transaction.recorded.v1', $1, '{}', COALESCE($2::outbox_status, 'pending'), $3) RETURNING *`,
    [randomUUID(), fields.status ?? null, fields.attempts ?? 0],
  );
}

function insertTotal(
  userId: string,
  accountId: string,
  fields: { kind?: string; total?: number; count?: number; categoryId?: string | null } = {},
) {
  return pool.query(
    `INSERT INTO monthly_totals (user_id, account_id, month, category_id, kind, total_minor, transaction_count)
     VALUES ($1, $2, '2026-12-01', $3, $4, $5, $6)`,
    [userId, accountId, fields.categoryId ?? null, fields.kind ?? "expense", fields.total ?? 500, fields.count ?? 1],
  );
}

beforeAll(() => pool.query("SELECT 1"));
beforeEach(() => pool.query("TRUNCATE users, outbox_events, processed_events CASCADE"));
afterAll(() => pool.end());

describe("outbox_events", () => {
  it("starts pending with no attempts and is due now", async () => {
    const { rows } = await insertOutbox();
    expect(rows[0]).toMatchObject({ status: "pending", attempts: 0, locked_until: null, last_error_code: null });
    expect(rows[0].available_at).toBeInstanceOf(Date);
  });

  it("refuses an unknown status", async () => {
    await expect(insertOutbox({ status: "lost" })).rejects.toMatchObject({ code: INVALID_ENUM_VALUE });
  });

  it("refuses a negative attempt count", async () => {
    await expect(insertOutbox({ attempts: -1 })).rejects.toMatchObject({ code: CHECK_VIOLATION });
  });
});

describe("processed_events", () => {
  it("refuses the same event twice for one consumer", async () => {
    const eventId = randomUUID();
    await pool.query("INSERT INTO processed_events (consumer_name, event_id) VALUES ('totals', $1)", [eventId]);
    await expect(
      pool.query("INSERT INTO processed_events (consumer_name, event_id) VALUES ('totals', $1)", [eventId]),
    ).rejects.toMatchObject({ code: UNIQUE_VIOLATION });
  });

  it("allows the same event for a different consumer", async () => {
    const eventId = randomUUID();
    await pool.query("INSERT INTO processed_events (consumer_name, event_id) VALUES ('totals', $1)", [eventId]);
    await pool.query("INSERT INTO processed_events (consumer_name, event_id) VALUES ('audit', $1)", [eventId]);
  });
});

describe("monthly_totals", () => {
  it("refuses a second row for the same user, account, month, category and kind, even with no category", async () => {
    const user = await insertUser();
    const account = await insertAccount(user);
    await insertTotal(user, account);
    await expect(insertTotal(user, account)).rejects.toMatchObject({ code: UNIQUE_VIOLATION });
  });

  it("allows income and expense for the same month", async () => {
    const user = await insertUser();
    const account = await insertAccount(user);
    await insertTotal(user, account, { kind: "expense" });
    await insertTotal(user, account, { kind: "income" });
  });

  it("refuses a transfer kind", async () => {
    const user = await insertUser();
    const account = await insertAccount(user);
    await expect(insertTotal(user, account, { kind: "transfer_in" })).rejects.toMatchObject({ code: CHECK_VIOLATION });
  });

  it("refuses a negative total", async () => {
    const user = await insertUser();
    const account = await insertAccount(user);
    await expect(insertTotal(user, account, { total: -1 })).rejects.toMatchObject({ code: CHECK_VIOLATION });
  });

  it("refuses a count of zero", async () => {
    const user = await insertUser();
    const account = await insertAccount(user);
    await expect(insertTotal(user, account, { count: 0 })).rejects.toMatchObject({ code: CHECK_VIOLATION });
  });

  it("refuses a row for an account that does not exist", async () => {
    const user = await insertUser();
    await expect(insertTotal(user, randomUUID())).rejects.toMatchObject({ code: FOREIGN_KEY_VIOLATION });
  });
});
