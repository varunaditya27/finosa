import { describe, expect, it } from "vitest";
import { createEventBus } from "../../infrastructure/events/event-bus.ts";
import { createTestLogger } from "../../testing/test-logger.ts";
import { createRecordedAudit } from "./transactions.audit.ts";
import { TRANSACTION_RECORDED, type TransactionRecordedV1 } from "./transactions.events.ts";

const event = (userId: string): TransactionRecordedV1 => ({
  eventId: crypto.randomUUID(),
  eventType: TRANSACTION_RECORDED,
  schemaVersion: 1,
  occurredAt: new Date().toISOString(),
  aggregateId: "t1",
  payload: { transactionId: "t1", userId, accountId: "a1" },
});

describe("recorded-transaction audit", () => {
  it("counts per user and logs ids only", () => {
    const { logger, lines } = createTestLogger();
    const bus = createEventBus(logger);
    const audit = createRecordedAudit(bus, logger);
    bus.publish(TRANSACTION_RECORDED, event("u1"));
    bus.publish(TRANSACTION_RECORDED, event("u1"));
    bus.publish(TRANSACTION_RECORDED, event("u2"));
    expect(audit.count("u1")).toBe(2);
    expect(audit.count("u2")).toBe(1);
    expect(audit.count("nobody")).toBe(0);
    const logLine = lines.find((l) => l.msg === "transaction recorded");
    expect(logLine).toMatchObject({ transactionId: "t1" });
    expect(JSON.stringify(logLine)).not.toMatch(/u1|a1/);
  });

  it("counts the same event once when it is delivered twice", () => {
    const { logger } = createTestLogger();
    const bus = createEventBus(logger);
    const audit = createRecordedAudit(bus, logger);
    const e = event("u1");
    bus.publish(TRANSACTION_RECORDED, e);
    bus.publish(TRANSACTION_RECORDED, e);
    expect(audit.count("u1")).toBe(1);
  });
});
