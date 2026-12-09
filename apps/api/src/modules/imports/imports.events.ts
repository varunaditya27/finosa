import { randomUUID } from "node:crypto";

export const IMPORT_COMPLETED = "import.completed.v1";

export type ImportCompletedV1 = {
  eventId: string;
  eventType: typeof IMPORT_COMPLETED;
  schemaVersion: 1;
  occurredAt: string;
  aggregateId: string;
  payload: { batchId: string; userId: string; accountId: string };
};

// One event per committed batch, not per row, so a large import rebuilds each month once. Ids only.
export function importCompleted(userId: string, batch: { id: string; accountId: string }): ImportCompletedV1 {
  return {
    eventId: randomUUID(),
    eventType: IMPORT_COMPLETED,
    schemaVersion: 1,
    occurredAt: new Date().toISOString(),
    aggregateId: batch.id,
    payload: { batchId: batch.id, userId, accountId: batch.accountId },
  };
}
