import { KafkaJS } from "@confluentinc/kafka-javascript";
import type { Logger } from "pino";
import type { RelayProducer } from "./kafka.relay.ts";
import { PermanentFailure, type OutboxHandler } from "./outbox.worker.ts";

export const EVENTS_TOPIC = "finosa.events";

// Starting values, like the outbox settings. After the last wait fails, the event goes to the dead-letter topic.
export const RETRY_DELAYS_MS = [5_000, 30_000, 300_000];

/** A Kafka message with its parts already turned into strings. */
export interface KafkaMessage {
  topic: string;
  partition: number;
  offset: string;
  /** Milliseconds since 1970 at which the message was written, as a string. */
  timestamp: string;
  key: string;
  value: string;
  headers: Record<string, string>;
}

/** Retry and dead-letter topics belong to one consumer, so a failure here never reaches another consumer. */
export function consumerTopics(name: string, base = EVENTS_TOPIC, delaysMs = RETRY_DELAYS_MS) {
  return {
    retry: delaysMs.map((_, i) => `${base}.${name}.retry-${i + 1}`),
    dlt: `${base}.${name}.dlt`,
  };
}

/** Thrown for a retry message whose wait has not passed. The runner pauses the partition and lets Kafka deliver the message again. */
export class NotDueYet extends Error {
  override name = "NotDueYet";
  readonly waitMs: number;
  constructor(waitMs: number) {
    super(`due in ${waitMs} ms`);
    this.waitMs = waitMs;
  }
}

export function createMessageProcessor(deps: {
  name: string;
  handlers: Record<string, OutboxHandler>;
  producer: RelayProducer;
  now?: () => number;
  /** The main topic and the waits can be replaced so tests need not wait minutes. */
  topic?: string;
  delaysMs?: number[];
}) {
  const { name, handlers, producer, now = Date.now, topic = EVENTS_TOPIC, delaysMs = RETRY_DELAYS_MS } = deps;
  const topics = consumerTopics(name, topic, delaysMs);

  /** Writes the message to another topic and waits for Kafka to confirm, so a failure here fails the message and it is delivered again. */
  async function moveTo(topic: string, msg: KafkaMessage, errorCode: string): Promise<void> {
    await producer.send({
      topic,
      messages: [
        {
          key: msg.key,
          value: msg.value,
          headers: {
            ...msg.headers,
            error: errorCode,
            originTopic: msg.headers.originTopic ?? msg.topic,
            originPartition: msg.headers.originPartition ?? String(msg.partition),
            originOffset: msg.headers.originOffset ?? msg.offset,
          },
        },
      ],
    });
  }

  return async function process(msg: KafkaMessage): Promise<void> {
    const tier = topics.retry.indexOf(msg.topic) + 1;
    if (tier > 0) {
      const waitMs = Number(msg.timestamp) + delaysMs[tier - 1]! - now();
      if (waitMs > 0) throw new NotDueYet(waitMs);
    }

    const { eventId, eventType } = msg.headers;
    const handler = eventType ? handlers[eventType] : undefined;
    if (!handler) return;

    let payload: unknown;
    try {
      payload = JSON.parse(msg.value);
    } catch {
      return moveTo(topics.dlt, msg, "UnreadableMessage");
    }
    if (!eventId) return moveTo(topics.dlt, msg, "UnreadableMessage");

    try {
      await handler({ id: eventId, eventType: eventType!, payload });
    } catch (err) {
      // Only the error's class name travels with the message: its text could contain financial details.
      const errorCode = err instanceof Error ? err.name : "unknown";
      const last = tier >= delaysMs.length;
      await moveTo(err instanceof PermanentFailure || last ? topics.dlt : topics.retry[tier]!, msg, errorCode);
    }
  };
}

function kafkaLogger(logger: Logger): KafkaJS.Logger {
  const adapter: KafkaJS.Logger = {
    info: (message, extra) => logger.info(extra, message),
    warn: (message, extra) => logger.warn(extra, message),
    debug: (message, extra) => logger.debug(extra, message),
    // The client logs every thrown error as an error, and waiting for a retry to fall due is thrown on purpose.
    error: (message, extra) => (message.includes("NotDueYet") ? logger.debug(extra, message) : logger.error(extra, message)),
    namespace: () => adapter,
    setLogLevel: () => {},
  };
  return adapter;
}

const text = (value: Buffer | string | null | undefined) => (value == null ? "" : value.toString());

/** Turns what the Kafka client delivers (bytes) into the strings the rest of the code uses. */
export function toKafkaMessage(
  topic: string,
  partition: number,
  message: { offset: string; timestamp: string; key?: Buffer | null; value?: Buffer | null; headers?: Record<string, unknown> },
): KafkaMessage {
  return {
    topic,
    partition,
    offset: message.offset,
    timestamp: message.timestamp,
    key: text(message.key),
    value: text(message.value),
    headers: Object.fromEntries(Object.entries(message.headers ?? {}).map(([k, v]) => [k, text(v as Buffer | string)])),
  };
}

/**
 * Reads the main topic and this consumer's retry topics in a group named after the topic and the consumer, so it keeps its own place.
 * A message is done when the processor returns. If it throws, Kafka delivers the message again, and the offset is not saved.
 */
export async function runKafkaConsumer(deps: {
  brokers: string;
  name: string;
  handlers: Record<string, OutboxHandler>;
  producer: RelayProducer;
  logger: Logger;
  topic?: string;
  delaysMs?: number[];
}) {
  const { brokers, name, logger, topic = EVENTS_TOPIC, delaysMs = RETRY_DELAYS_MS } = deps;
  const process = createMessageProcessor({ name, handlers: deps.handlers, producer: deps.producer, topic, delaysMs });
  const consumer = new KafkaJS.Kafka({
    kafkaJS: { brokers: brokers.split(","), logLevel: KafkaJS.logLevel.ERROR, logger: kafkaLogger(logger) },
  }).consumer({ kafkaJS: { groupId: `${topic}.${name}`, fromBeginning: true } });
  const timers = new Set<NodeJS.Timeout>();

  await consumer.connect();
  await consumer.subscribe({ topics: [topic, ...consumerTopics(name, topic, delaysMs).retry] });
  await consumer.run({
    eachMessage: async ({ topic, partition, message }) => {
      try {
        await process(toKafkaMessage(topic, partition, message));
      } catch (err) {
        if (err instanceof NotDueYet) {
          // Waiting inside the handler would look like a dead consumer to Kafka, so pause just this partition instead.
          const partitions = [{ topic, partitions: [partition] }];
          consumer.pause(partitions);
          const timer = setTimeout(() => {
            timers.delete(timer);
            try {
              consumer.resume(partitions);
            } catch (resumeError) {
              // resume throws once the consumer is disconnected. Raising it from a timer would crash the process.
              logger.warn({ consumer: name, resumeError }, "could not resume a paused partition");
            }
          }, err.waitMs);
          timers.add(timer);
        }
        throw err;
      }
    },
  });
  logger.info({ consumer: name }, "kafka consumer started");

  return {
    async stop() {
      for (const timer of timers) clearTimeout(timer);
      await consumer.disconnect();
    },
  };
}
