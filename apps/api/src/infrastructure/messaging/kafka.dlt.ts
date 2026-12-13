import { KafkaJS } from "@confluentinc/kafka-javascript";
import { consumerTopics, EVENTS_TOPIC, RETRY_DELAYS_MS, toKafkaMessage, type KafkaMessage } from "./kafka.consumer.ts";
import type { RelayProducer } from "./kafka.relay.ts";

const READ_TIMEOUT_MS = 30_000;

/** Reads every message now in one consumer's dead-letter topic. It stops once it has them all, and changes nothing. */
export async function readDeadLetters(brokers: string, name: string, base = EVENTS_TOPIC, delaysMs = RETRY_DELAYS_MS): Promise<KafkaMessage[]> {
  const topic = consumerTopics(name, base, delaysMs).dlt;
  const kafka = new KafkaJS.Kafka({ kafkaJS: { brokers: brokers.split(","), logLevel: KafkaJS.logLevel.ERROR } });

  const admin = kafka.admin();
  await admin.connect();
  const offsets = await admin.fetchTopicOffsets(topic);
  await admin.disconnect();
  const expected = offsets.reduce((sum, p) => sum + Number(p.high) - Number(p.low), 0);
  if (expected === 0) return [];

  // A throwaway group that never saves its place, so reading leaves no trace and can be repeated.
  const consumer = kafka.consumer({ kafkaJS: { groupId: `dlt-reader-${crypto.randomUUID()}`, fromBeginning: true, autoCommit: false } });
  const found: KafkaMessage[] = [];
  try {
    await consumer.connect();
    await consumer.subscribe({ topic });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`read ${found.length} of ${expected} dead letters in ${READ_TIMEOUT_MS} ms`)), READ_TIMEOUT_MS);
      void consumer.run({
        eachMessage: async ({ partition, message }) => {
          found.push(toKafkaMessage(topic, partition, message));
          if (found.length >= expected) {
            clearTimeout(timer);
            resolve();
          }
        },
      });
    });
  } finally {
    await consumer.disconnect();
  }
  return found;
}

/**
 * Copies every dead letter into the consumer's first retry topic, so it is tried again after the first wait. The dead-letter topic
 * keeps its messages. A repeat is harmless because a consumer skips an event it has already handled.
 */
export async function replayDeadLetters(brokers: string, name: string, producer: RelayProducer, base = EVENTS_TOPIC, delaysMs = RETRY_DELAYS_MS): Promise<number> {
  const letters = await readDeadLetters(brokers, name, base, delaysMs);
  if (letters.length === 0) return 0;
  await producer.send({
    topic: consumerTopics(name, base, delaysMs).retry[0]!,
    messages: letters.map(({ key, value, headers }) => ({ key, value, headers })),
  });
  return letters.length;
}
