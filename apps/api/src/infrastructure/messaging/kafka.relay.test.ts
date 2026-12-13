import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestLogger } from "../../testing/test-logger.ts";
import { createPrismaClient } from "../database/client.ts";
import { relayHandler } from "./kafka.relay.ts";
import { createOutboxRepository } from "./outbox.repository.ts";
import { createOutboxWorker, PermanentFailure } from "./outbox.worker.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || new URL(url).pathname !== "/finosa_test") {
  throw new Error("TEST_DATABASE_URL must point at the finosa_test database");
}

const db = createPrismaClient(url);
const outbox = createOutboxRepository(db);

const accountId = crypto.randomUUID();
const envelope = {
  eventId: crypto.randomUUID(),
  eventType: "transaction.recorded.v1",
  schemaVersion: 1,
  payload: { transactionId: crypto.randomUUID(), userId: crypto.randomUUID(), accountId },
};
const event = { id: envelope.eventId, eventType: envelope.eventType, payload: envelope };

describe("the relay handler", () => {
  it("sends the stored event to the topic, keyed by account id, with its id and type in headers", async () => {
    const send = vi.fn().mockResolvedValue([]);
    await relayHandler({ send }, "finosa.events")(event);
    expect(send).toHaveBeenCalledExactlyOnceWith({
      topic: "finosa.events",
      messages: [
        { key: accountId, value: JSON.stringify(envelope), headers: { eventId: event.id, eventType: event.eventType } },
      ],
    });
  });

  it("lets a failed send throw, so the worker retries the event", async () => {
    const send = vi.fn().mockRejectedValue(new Error("broker down"));
    await expect(relayHandler({ send }, "finosa.events")(event)).rejects.toThrow("broker down");
  });

  it("refuses an event with no account id, and sends nothing", async () => {
    const send = vi.fn();
    const noAccount = { ...event, payload: { ...envelope, payload: { transactionId: crypto.randomUUID() } } };
    await expect(relayHandler({ send }, "finosa.events")(noAccount)).rejects.toBeInstanceOf(PermanentFailure);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("the relay inside the outbox worker", () => {
  beforeAll(() => db.$connect());
  afterAll(() => db.$disconnect());
  beforeEach(() => db.$executeRaw`TRUNCATE outbox_events, processed_events`);

  it("keeps an event waiting through any number of failed sends, and never quarantines it", async () => {
    const row = await db.outboxEvent.create({
      data: { eventType: event.eventType, aggregateId: crypto.randomUUID(), payload: envelope, availableAt: new Date(Date.now() - 60_000) },
    });
    const send = vi.fn().mockRejectedValue(new Error("broker down"));
    const worker = createOutboxWorker({
      outbox,
      logger: createTestLogger().logger,
      handlers: { [event.eventType]: relayHandler({ send }, "finosa.events") },
      config: { maxAttempts: Number.POSITIVE_INFINITY, baseDelayMs: 0, maxDelayMs: 0 },
    });
    for (let i = 0; i < 8; i++) await worker.runOnce();
    const stored = await db.outboxEvent.findUniqueOrThrow({ where: { id: row.id } });
    expect(stored).toMatchObject({ status: "pending", attempts: 8 });
    expect(send).toHaveBeenCalledTimes(8);
  });

  it("marks the event delivered once the send succeeds", async () => {
    const row = await db.outboxEvent.create({
      data: { eventType: event.eventType, aggregateId: crypto.randomUUID(), payload: envelope, availableAt: new Date(Date.now() - 60_000) },
    });
    const send = vi.fn().mockResolvedValue([]);
    const worker = createOutboxWorker({
      outbox,
      logger: createTestLogger().logger,
      handlers: { [event.eventType]: relayHandler({ send }, "finosa.events") },
    });
    await worker.runOnce();
    expect((await db.outboxEvent.findUniqueOrThrow({ where: { id: row.id } })).status).toBe("delivered");
  });
});
