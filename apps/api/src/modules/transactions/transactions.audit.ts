import type { Logger } from "pino";
import type { EventBus } from "../../infrastructure/events/event-bus.ts";
import { TRANSACTION_RECORDED, type TransactionRecordedV1 } from "./transactions.events.ts";

export function createRecordedAudit(bus: EventBus, logger: Logger) {
  const counts = new Map<string, number>();
  // shortcut: ids live in memory and grow without limit, M6 stores processed event ids in the database.
  const seen = new Set<string>();

  bus.subscribe<TransactionRecordedV1>(TRANSACTION_RECORDED, (event) => {
    if (seen.has(event.eventId)) return;
    seen.add(event.eventId);
    counts.set(event.payload.userId, (counts.get(event.payload.userId) ?? 0) + 1);
    logger.info({ eventId: event.eventId, transactionId: event.payload.transactionId }, "transaction recorded");
  });

  return { count: (userId: string) => counts.get(userId) ?? 0 };
}
