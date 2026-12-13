import { describe, expect, it, vi } from "vitest";
import { consumerTopics, createMessageProcessor, NotDueYet, RETRY_DELAYS_MS, type KafkaMessage } from "./kafka.consumer.ts";
import { PermanentFailure } from "./outbox.worker.ts";

const NAME = "category-suggestions";
const topics = consumerTopics(NAME);
const NOW = 1_800_000_000_000;
const envelope = { schemaVersion: 1, payload: { accountId: crypto.randomUUID() } };

function message(overrides: Partial<KafkaMessage> = {}): KafkaMessage {
  return {
    topic: "finosa.events",
    partition: 3,
    offset: "41",
    timestamp: String(NOW - 1_000_000),
    key: envelope.payload.accountId,
    value: JSON.stringify(envelope),
    headers: { eventId: "evt-1", eventType: "transaction.recorded.v1" },
    ...overrides,
  };
}

function setup(handler: (event: { id: string; eventType: string; payload: unknown }) => Promise<void> = async () => {}) {
  const send = vi.fn().mockResolvedValue([]);
  const handle = vi.fn(handler);
  const process = createMessageProcessor({
    name: NAME,
    handlers: { "transaction.recorded.v1": handle },
    producer: { send },
    now: () => NOW,
  });
  return { process, send, handle };
}

describe("the topics of a consumer", () => {
  it("has three retry topics and a dead-letter topic of its own", () => {
    expect(topics).toEqual({
      retry: ["finosa.events.category-suggestions.retry-1", "finosa.events.category-suggestions.retry-2", "finosa.events.category-suggestions.retry-3"],
      dlt: "finosa.events.category-suggestions.dlt",
    });
    expect(RETRY_DELAYS_MS).toEqual([5_000, 30_000, 300_000]);
  });
});

describe("handling a message", () => {
  it("passes the event to the handler as the outbox worker would, and sends nothing on success", async () => {
    const { process, send, handle } = setup();
    await process(message());
    expect(handle).toHaveBeenCalledExactlyOnceWith({ id: "evt-1", eventType: "transaction.recorded.v1", payload: envelope });
    expect(send).not.toHaveBeenCalled();
  });

  it("ignores an event type the consumer has no handler for", async () => {
    const { process, send, handle } = setup();
    await process(message({ headers: { eventId: "evt-2", eventType: "import.completed.v1" } }));
    expect(handle).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
});

describe("a failed handler", () => {
  const fail = async () => {
    throw Object.assign(new Error("secret amount 42.00"), { name: "SomeError" });
  };

  it("moves the event to the first retry topic, keeping key, value and headers, with the error class and its origin", async () => {
    const { process, send } = setup(fail);
    await process(message());
    expect(send).toHaveBeenCalledExactlyOnceWith({
      topic: topics.retry[0],
      messages: [
        {
          key: envelope.payload.accountId,
          value: JSON.stringify(envelope),
          headers: {
            eventId: "evt-1",
            eventType: "transaction.recorded.v1",
            error: "SomeError",
            originTopic: "finosa.events",
            originPartition: "3",
            originOffset: "41",
          },
        },
      ],
    });
  });

  it("never copies the error message, which could hold financial details", async () => {
    const { process, send } = setup(fail);
    await process(message());
    expect(JSON.stringify(send.mock.calls)).not.toContain("secret amount");
  });

  it("walks up the tiers, and keeps the original place through every hop", async () => {
    const origin = { originTopic: "finosa.events", originPartition: "3", originOffset: "41" };
    const retried = { eventId: "evt-1", eventType: "transaction.recorded.v1", ...origin };
    const { process, send } = setup(fail);
    await process(message({ topic: topics.retry[0]!, headers: retried, timestamp: String(NOW - 5_000) }));
    await process(message({ topic: topics.retry[1]!, headers: retried, timestamp: String(NOW - 30_000) }));
    expect(send.mock.calls.map(([record]) => record.topic)).toEqual([topics.retry[1], topics.retry[2]]);
    expect(send.mock.calls[1]![0].messages[0].headers).toMatchObject(origin);
  });

  it("goes to the dead-letter topic after the last tier fails", async () => {
    const { process, send } = setup(fail);
    await process(message({ topic: topics.retry[2]! }));
    expect(send.mock.calls[0]![0].topic).toBe(topics.dlt);
  });

  it("goes straight to the dead-letter topic on a PermanentFailure", async () => {
    const { process, send } = setup(async () => {
      throw new PermanentFailure("bad event");
    });
    await process(message());
    expect(send.mock.calls[0]![0].topic).toBe(topics.dlt);
    expect(send.mock.calls[0]![0].messages[0].headers.error).toBe("PermanentFailure");
  });

  it("sends an unreadable value straight to the dead-letter topic", async () => {
    const { process, send, handle } = setup();
    await process(message({ value: "{not json" }));
    expect(handle).not.toHaveBeenCalled();
    expect(send.mock.calls[0]![0].topic).toBe(topics.dlt);
  });

  it("fails the message itself when the next topic cannot be written, so Kafka delivers it again", async () => {
    const { process, send } = setup(fail);
    send.mockRejectedValue(new Error("broker down"));
    await expect(process(message())).rejects.toThrow("broker down");
  });
});

describe("waiting for a retry to be due", () => {
  it("throws NotDueYet with the time left, and does not call the handler", async () => {
    const { process, handle } = setup();
    const wait = await process(message({ topic: topics.retry[0]!, timestamp: String(NOW - 2_000) })).catch((e) => e);
    expect(wait).toBeInstanceOf(NotDueYet);
    expect(wait.waitMs).toBe(3_000);
    expect(handle).not.toHaveBeenCalled();
  });

  it("handles the message once its wait has passed", async () => {
    const { process, handle } = setup();
    await process(message({ topic: topics.retry[1]!, timestamp: String(NOW - 30_000) }));
    expect(handle).toHaveBeenCalledOnce();
  });

  it("uses a longer wait for a later tier", async () => {
    const { process } = setup();
    const wait = await process(message({ topic: topics.retry[2]!, timestamp: String(NOW) })).catch((e) => e);
    expect(wait.waitMs).toBe(300_000);
  });
});
