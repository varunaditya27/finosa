import { KafkaJS } from "@confluentinc/kafka-javascript";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestLogger } from "../../testing/test-logger.ts";
import { consumerTopics, runKafkaConsumer } from "./kafka.consumer.ts";
import { createRelayProducer } from "./kafka.relay.ts";
import { PermanentFailure, type OutboxHandler } from "./outbox.worker.ts";

const brokers = process.env.KAFKA_BROKERS;
const EVENT = "transaction.recorded.v1";
const delaysMs = [2000, 2000, 2000];

describe.skipIf(!brokers)("consumers on a real Kafka", () => {
  const run = crypto.randomUUID().slice(0, 8);
  const base = `finosa.test.${run}`;
  const names = [`retrying-${run}`, `failing-${run}`, `healthy-${run}`];
  const kafka = new KafkaJS.Kafka({ kafkaJS: { brokers: [brokers!], logLevel: KafkaJS.logLevel.NOTHING } });
  const admin = kafka.admin();
  const stoppers: (() => Promise<void>)[] = [];
  let producer: Awaited<ReturnType<typeof createRelayProducer>>;

  beforeAll(async () => {
    await admin.connect();
    const topics = [base, ...names.flatMap((n) => [...consumerTopics(n, base, delaysMs).retry, consumerTopics(n, base, delaysMs).dlt])];
    await admin.createTopics({ topics: topics.map((topic) => ({ topic, numPartitions: 2 })) });
    producer = await createRelayProducer(brokers!);
  });
  afterAll(async () => {
    for (const stop of stoppers) await stop();
    await producer.disconnect();
    await admin.deleteTopics({ topics: [base, ...names.flatMap((n) => [...consumerTopics(n, base, delaysMs).retry, consumerTopics(n, base, delaysMs).dlt])] });
    await admin.disconnect();
  });

  async function start(name: string, handler: OutboxHandler) {
    const { logger, lines } = createTestLogger();
    const consumer = await runKafkaConsumer({
      brokers: brokers!,
      name,
      topic: base,
      delaysMs,
      handlers: { [EVENT]: handler },
      producer,
      logger,
    });
    stoppers.push(consumer.stop);
    return lines;
  }

  const publish = (id: string) =>
    producer.send({ topic: base, messages: [{ key: crypto.randomUUID(), value: JSON.stringify({ n: id }), headers: { eventId: id, eventType: EVENT } }] });

  async function waitFor(condition: () => boolean | Promise<boolean>, ms = 40_000) {
    const end = Date.now() + ms;
    while (!(await condition())) {
      if (Date.now() > end) throw new Error("timed out waiting");
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  async function count(topic: string) {
    const offsets = await admin.fetchTopicOffsets(topic);
    return offsets.reduce((sum, p) => sum + Number(p.high) - Number(p.low), 0);
  }

  async function readHeaders(topic: string) {
    const consumer = kafka.consumer({ kafkaJS: { groupId: `reader-${crypto.randomUUID()}`, fromBeginning: true } });
    await consumer.connect();
    await consumer.subscribe({ topic });
    let headers: Record<string, string> | undefined;
    void consumer.run({
      eachMessage: async ({ message }) => {
        headers = Object.fromEntries(Object.entries(message.headers ?? {}).map(([k, v]) => [k, String(v)]));
      },
    });
    await waitFor(() => headers !== undefined, 20_000);
    await consumer.disconnect();
    return headers!;
  }

  it("retries a failing handler after the wait, and stops once it succeeds", async () => {
    const calls: number[] = [];
    const lines = await start(names[0]!, async () => {
      calls.push(Date.now());
      if (calls.length < 3) throw new Error("not yet");
    });
    await publish("retry-me");
    await waitFor(() => calls.length >= 3);
    expect(calls[1]! - calls[0]!).toBeGreaterThanOrEqual(1800);
    expect(calls[2]! - calls[1]!).toBeGreaterThanOrEqual(1800);
    expect(await count(consumerTopics(names[0]!, base, delaysMs).dlt)).toBe(0);
    expect(calls).toHaveLength(3);
    // One wait per retry. Without the pause, Kafka would hand the same message back over and over until it fell due.
    expect(lines.filter((l) => String(l.msg).includes("NotDueYet")).length).toBeLessThanOrEqual(4);
    // The group id carries the topic, so consumers of different topics (such as the crash drill's) can never share a group.
    expect((await admin.listGroups()).groups.map((g) => g.groupId)).toContain(`${base}.${names[0]}`);
  }, 90_000);

  it("dead-letters a permanent failure for that consumer only, and another consumer still handles the event once", async () => {
    const healthy: string[] = [];
    await start(names[1]!, async (event) => {
      // Consumers start from the beginning of the topic, so this one also receives the first test's event.
      if (event.id === "shared") throw new PermanentFailure("never");
    });
    await start(names[2]!, async (event) => {
      healthy.push(event.id);
    });
    await publish("shared");
    await waitFor(() => healthy.includes("shared"));
    const deadTopic = consumerTopics(names[1]!, base, delaysMs).dlt;
    await waitFor(async () => (await count(deadTopic)) > 0);
    expect(await count(deadTopic)).toBe(1);
    expect(await count(consumerTopics(names[1]!, base, delaysMs).retry[0]!)).toBe(0);
    expect(await readHeaders(deadTopic)).toMatchObject({ eventId: "shared", error: "PermanentFailure", originTopic: base });
    expect(healthy.filter((id) => id === "shared")).toHaveLength(1);
    expect(await count(consumerTopics(names[2]!, base, delaysMs).dlt)).toBe(0);
  }, 90_000);
});
