import { randomUUID } from "node:crypto";
import type { Transaction } from "./transactions.repository.ts";

export const TRANSACTION_RECORDED = "transaction.recorded.v1";
export const TRANSACTION_VOIDED = "transaction.voided.v1";
export const CATEGORY_CHANGED = "category.changed.v1";

export type TransactionEventType = typeof TRANSACTION_RECORDED | typeof TRANSACTION_VOIDED | typeof CATEGORY_CHANGED;

export type TransactionEventV1 = {
  eventId: string;
  eventType: TransactionEventType;
  schemaVersion: 1;
  occurredAt: string;
  aggregateId: string;
  payload: { transactionId: string; userId: string; accountId: string };
};

// Ids only: consumers fetch amounts and descriptions through authorised reads, so the event leaks nothing.
export function transactionEvent(
  eventType: TransactionEventType,
  userId: string,
  transaction: Pick<Transaction, "id" | "accountId">,
): TransactionEventV1 {
  return {
    eventId: randomUUID(),
    eventType,
    schemaVersion: 1,
    occurredAt: new Date().toISOString(),
    aggregateId: transaction.id,
    payload: { transactionId: transaction.id, userId, accountId: transaction.accountId },
  };
}
