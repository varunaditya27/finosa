import { KafkaJS } from "@confluentinc/kafka-javascript";
import { z } from "zod";
import { PermanentFailure, type OutboxHandler } from "./outbox.worker.ts";

/** The part of a Kafka producer the relay uses. `send` resolves once the broker has confirmed the write, and rejects otherwise. */
export interface RelayProducer {
  send(record: {
    topic: string;
    messages: { key: string; value: string; headers: Record<string, string> }[];
  }): Promise<unknown>;
}

/**
 * A connected producer that waits for every in-sync copy to confirm each write (`acks: -1`) and drops duplicates its own retries would
 * make (`idempotent`). A crash after the confirmation but before the row is marked delivered can still publish an event twice.
 */
export async function createRelayProducer(brokers: string) {
  const producer = new KafkaJS.Kafka({ kafkaJS: { brokers: brokers.split(","), logLevel: KafkaJS.logLevel.ERROR } }).producer({
    kafkaJS: { idempotent: true, acks: -1 },
  });
  await producer.connect();
  return producer;
}

const envelope = z.object({ payload: z.object({ accountId: z.uuid() }) });

/**
 * Publishes a stored event to Kafka. The account id is the key, so all events of one account land in one partition, in order.
 * A failed send throws, and the outbox worker retries it. An event with no account id can never be sent, so it is quarantined.
 */
export function relayHandler(producer: RelayProducer, topic: string): OutboxHandler {
  return async (event) => {
    const parsed = envelope.safeParse(event.payload);
    if (!parsed.success) throw new PermanentFailure("the event has no account id");
    await producer.send({
      topic,
      messages: [
        {
          key: parsed.data.payload.accountId,
          value: JSON.stringify(event.payload),
          headers: { eventId: event.id, eventType: event.eventType },
        },
      ],
    });
  };
}
