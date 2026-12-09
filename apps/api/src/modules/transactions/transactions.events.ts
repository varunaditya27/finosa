import { randomUUID } from "node:crypto";
import type { Transaction } from "./transactions.repository.ts";

export const TRANSACTION_RECORDED = "transaction.recorded.v1";

export interface TransactionRecordedV1 {
  eventId: string;
  eventType: typeof TRANSACTION_RECORDED;
  schemaVersion: 1;
  occurredAt: string;
  aggregateId: string;
  payload: { transactionId: string; userId: string; accountId: string };
}

// Ids only: consumers fetch amounts and descriptions through authorised reads, so the event leaks nothing.
export function transactionRecorded(userId: string, transaction: Transaction): TransactionRecordedV1 {
  return {
    eventId: randomUUID(),
    eventType: TRANSACTION_RECORDED,
    schemaVersion: 1,
    occurredAt: new Date().toISOString(),
    aggregateId: transaction.id,
    payload: { transactionId: transaction.id, userId, accountId: transaction.accountId },
  };
}
