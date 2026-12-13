import { KafkaJS } from "@confluentinc/kafka-javascript";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { consumerTopics } from "./kafka.consumer.ts";
import { readDeadLetters, replayDeadLetters } from "./kafka.dlt.ts";
import { createRelayProducer } from "./kafka.relay.ts";

const brokers = process.env.KAFKA_BROKERS;

describe.skipIf(!brokers)("dead letters on a real Kafka", () => {
  const run = crypto.randomUUID().slice(0, 8);
  const base = `finosa.test.${run}`;
  const name = `dlt-${run}`;
  const topics = consumerTopics(name, base);
  const admin = new KafkaJS.Kafka({ kafkaJS: { brokers: [brokers!], logLevel: KafkaJS.logLevel.NOTHING } }).admin();
  let producer: Awaited<ReturnType<typeof createRelayProducer>>;

  beforeAll(async () => {
    await admin.connect();
    await admin.createTopics({ topics: [...topics.retry, topics.dlt].map((topic) => ({ topic, numPartitions: 2 })) });
    producer = await createRelayProducer(brokers!);
  });
  afterAll(async () => {
    await producer.disconnect();
    await admin.deleteTopics({ topics: [...topics.retry, topics.dlt] });
    await admin.disconnect();
  });

  const count = async (topic: string) =>
    (await admin.fetchTopicOffsets(topic)).reduce((sum, p) => sum + Number(p.high) - Number(p.low), 0);

  async function readTopic(topic: string, expected: number) {
    const consumer = new KafkaJS.Kafka({ kafkaJS: { brokers: [brokers!], logLevel: KafkaJS.logLevel.NOTHING } }).consumer({
      kafkaJS: { groupId: `reader-${crypto.randomUUID()}`, fromBeginning: true },
    });
    await consumer.connect();
    await consumer.subscribe({ topic });
    const headers: Record<string, string>[] = [];
    await new Promise<void>((resolve) => {
      void consumer.run({
        eachMessage: async ({ message }) => {
          headers.push(Object.fromEntries(Object.entries(message.headers ?? {}).map(([k, v]) => [k, String(v)])));
          if (headers.length === expected) resolve();
        },
      });
    });
    await consumer.disconnect();
    return headers;
  }

  it("reads nothing from an empty dead-letter topic", async () => {
    expect(await readDeadLetters(brokers!, name, base)).toEqual([]);
  }, 30_000);

  it("reads every dead letter, then replays them into the first retry topic and leaves the dead-letter topic as it is", async () => {
    const letters = [1, 2, 3].map((n) => ({
      key: `account-${n}`,
      value: JSON.stringify({ n }),
      headers: { eventId: `evt-${n}`, eventType: "transaction.recorded.v1", error: "SomeError", originTopic: base },
    }));
    await producer.send({ topic: topics.dlt, messages: letters });

    const read = await readDeadLetters(brokers!, name, base);
    expect(read.map((m) => m.headers.eventId).sort()).toEqual(["evt-1", "evt-2", "evt-3"]);
    expect(read.find((m) => m.headers.eventId === "evt-2")).toMatchObject({ key: "account-2", value: JSON.stringify({ n: 2 }), headers: { error: "SomeError" } });

    expect(await replayDeadLetters(brokers!, name, producer, base)).toBe(3);
    expect(await count(topics.retry[0]!)).toBe(3);
    expect(await count(topics.retry[1]!)).toBe(0);
    expect(await count(topics.dlt)).toBe(3);

    const replayed = await readTopic(topics.retry[0]!, 3);
    expect(replayed.map((h) => h.eventId).sort()).toEqual(["evt-1", "evt-2", "evt-3"]);
    expect(replayed.every((h) => h.eventType === "transaction.recorded.v1")).toBe(true);
  }, 60_000);
});
