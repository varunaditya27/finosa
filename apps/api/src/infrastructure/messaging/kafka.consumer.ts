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
export function consumerTopics(name: string) {
  return {
    retry: RETRY_DELAYS_MS.map((_, i) => `${EVENTS_TOPIC}.${name}.retry-${i + 1}`),
    dlt: `${EVENTS_TOPIC}.${name}.dlt`,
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
}) {
  const { name, handlers, producer, now = Date.now } = deps;
  const topics = consumerTopics(name);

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
      const waitMs = Number(msg.timestamp) + RETRY_DELAYS_MS[tier - 1]! - now();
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
      const last = tier >= RETRY_DELAYS_MS.length;
      await moveTo(err instanceof PermanentFailure || last ? topics.dlt : topics.retry[tier]!, msg, errorCode);
    }
  };
}
