import { KafkaJS } from "@confluentinc/kafka-javascript";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRelayProducer, relayHandler } from "./kafka.relay.ts";

const brokers = process.env.KAFKA_BROKERS;

describe.skipIf(!brokers)("the relay against a real Kafka", () => {
  const topic = `finosa.test.${crypto.randomUUID()}`;
  const admin = new KafkaJS.Kafka({ kafkaJS: { brokers: [brokers!], logLevel: KafkaJS.logLevel.NOTHING } }).admin();

  beforeAll(async () => {
    await admin.connect();
    await admin.createTopics({ topics: [{ topic, numPartitions: 12 }] });
  });
  afterAll(async () => {
    await admin.deleteTopics({ topics: [topic] });
    await admin.disconnect();
  });

  const eventFor = (accountId: string, n: number) => ({
    id: crypto.randomUUID(),
    eventType: "transaction.recorded.v1",
    payload: { schemaVersion: 1, payload: { accountId, n } },
  });

  it("keeps each account's events in order inside one partition, with the headers", async () => {
    const [a, b] = [crypto.randomUUID(), crypto.randomUUID()];
    const events = [0, 1, 2, 3].flatMap((n) => [eventFor(a, n), eventFor(b, n)]);
    const producer = await createRelayProducer(brokers!);
    const relay = relayHandler(producer, topic);
    for (const event of events) await relay(event);
    await producer.disconnect();

    const consumer = new KafkaJS.Kafka({ kafkaJS: { brokers: [brokers!], logLevel: KafkaJS.logLevel.NOTHING } }).consumer({
      kafkaJS: { groupId: `test-${crypto.randomUUID()}`, fromBeginning: true },
    });
    await consumer.connect();
    await consumer.subscribe({ topic });
    const received: { partition: number; key: string; n: number; eventId: string }[] = [];
    await new Promise<void>((resolve) => {
      void consumer.run({
        eachMessage: async ({ partition, message }) => {
          const body = JSON.parse(message.value!.toString());
          received.push({ partition, key: message.key!.toString(), n: body.payload.n, eventId: message.headers!.eventId!.toString() });
          if (received.length === events.length) resolve();
        },
      });
    });
    await consumer.disconnect();

    for (const account of [a, b]) {
      const mine = received.filter((m) => m.key === account);
      expect(mine.map((m) => m.n)).toEqual([0, 1, 2, 3]);
      expect(new Set(mine.map((m) => m.partition)).size).toBe(1);
    }
    expect(received.map((m) => m.eventId).sort()).toEqual(events.map((e) => e.id).sort());
  }, 60_000);
});
