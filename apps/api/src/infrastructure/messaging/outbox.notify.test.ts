import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPrismaClient } from "../database/client.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || new URL(url).pathname !== "/finosa_test") {
  throw new Error("TEST_DATABASE_URL must point at the finosa_test database");
}

const db = createPrismaClient(url);
const pool = new pg.Pool({ connectionString: url });
let listener: pg.Client;
let received: string[];

const row = () => ({ eventType: "x", aggregateId: crypto.randomUUID(), payload: {} });
const settle = () => new Promise((resolve) => setTimeout(resolve, 250));

beforeAll(async () => {
  await db.$connect();
  listener = new pg.Client({ connectionString: url });
  await listener.connect();
  await listener.query("LISTEN outbox");
  listener.on("notification", (message) => received.push(message.channel));
});
afterAll(async () => {
  await listener.end();
  await pool.end();
  await db.$disconnect();
});
beforeEach(async () => {
  await db.$executeRaw`TRUNCATE outbox_events`;
  received = [];
});

describe("the outbox wake-up signal", () => {
  it("is sent once for one inserted row", async () => {
    await db.outboxEvent.create({ data: row() });
    await settle();
    expect(received).toEqual(["outbox"]);
  });

  it("is sent once for a whole batch inserted in one statement", async () => {
    await db.outboxEvent.createMany({ data: [row(), row(), row()] });
    await settle();
    expect(received).toEqual(["outbox"]);
  });

  it("is merged into one when a transaction inserts several times", async () => {
    await db.$transaction(async (tx) => {
      await tx.outboxEvent.create({ data: row() });
      await tx.outboxEvent.create({ data: row() });
    });
    await settle();
    expect(received).toEqual(["outbox"]);
  });

  it("is not sent until the transaction commits", async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("INSERT INTO outbox_events (event_type, aggregate_id, payload) VALUES ('x', gen_random_uuid(), '{}')");
      await settle();
      expect(received).toEqual([]);
      await client.query("COMMIT");
      await settle();
      expect(received).toEqual(["outbox"]);
    } finally {
      client.release();
    }
  });

  it("is not sent when the transaction rolls back", async () => {
    await expect(
      db.$transaction(async (tx) => {
        await tx.outboxEvent.create({ data: row() });
        throw new Error("roll back");
      }),
    ).rejects.toThrow();
    await settle();
    expect(received).toEqual([]);
  });
});
