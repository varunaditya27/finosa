import { z } from "zod";
import type { Prisma, PrismaClient } from "../../infrastructure/database/generated/client.ts";
import { PermanentFailure, type OutboxHandler } from "../../infrastructure/messaging/outbox.worker.ts";
import { IMPORT_COMPLETED } from "../imports/imports.events.ts";
import { CATEGORY_CHANGED, TRANSACTION_RECORDED, TRANSACTION_VOIDED } from "../transactions/transactions.events.ts";

export const MONTHLY_TOTALS_CONSUMER = "monthly-totals";

// Extra fields are allowed so a newer producer does not break this consumer (doc 05, versioning).
const transactionEvent = z.object({
  schemaVersion: z.literal(1),
  payload: z.object({ transactionId: z.uuid(), userId: z.uuid() }),
});
const importEvent = z.object({
  schemaVersion: z.literal(1),
  payload: z.object({ batchId: z.uuid(), userId: z.uuid() }),
});

/**
 * Runs the work and records the event as handled in one database transaction, so a failed rebuild is retried instead
 * of skipped. An event this consumer already handled does nothing.
 */
const handleOnce = (db: PrismaClient, eventId: string, work: (tx: Prisma.TransactionClient) => Promise<void>) =>
  db.$transaction(async (tx) => {
    const inbox = await tx.processedEvent.createMany({
      data: [{ consumerName: MONTHLY_TOTALS_CONSUMER, eventId }],
      skipDuplicates: true,
    });
    if (inbox.count === 0) return;
    await work(tx);
  });

/**
 * Rebuilds one user, account and month of monthly_totals from the ledger. Rebuilding instead of adding means a repeat
 * or out-of-order event cannot drift the numbers. Counts posted income and expense, like the live summary.
 */
async function rebuildMonth(tx: Prisma.TransactionClient, userId: string, accountId: string, month: string): Promise<void> {
  // One rebuild of a month at a time: otherwise an older picture could be written last and hide a newer transaction.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${userId}:${accountId}:${month}`}, 0))`;
  await tx.monthlyTotal.deleteMany({ where: { userId, accountId, month: new Date(month) } });
  await tx.$executeRaw`
    INSERT INTO monthly_totals (user_id, account_id, month, category_id, kind, total_minor, transaction_count)
    SELECT user_id, account_id, ${month}::date, category_id, kind, sum(amount_minor), count(*)
    FROM transactions
    WHERE user_id = ${userId}::uuid AND account_id = ${accountId}::uuid
      AND status = 'posted' AND kind IN ('income', 'expense')
      AND effective_date >= ${month}::date AND effective_date < (${month}::date + interval '1 month')::date
    GROUP BY user_id, account_id, category_id, kind`;
}

/**
 * Handles every event that points at a transaction, whatever happened to it (recorded, voided, category changed):
 * the answer is the same, rebuild the month the transaction sits in from the ledger.
 */
export function createMonthlyTotalsProjector(db: PrismaClient): OutboxHandler {
  return async (event) => {
    const parsed = transactionEvent.safeParse(event.payload);
    if (!parsed.success) throw new PermanentFailure("malformed event");
    const { transactionId, userId } = parsed.data.payload;

    await handleOnce(db, event.id, async (tx) => {
      // The account and month come from the stored transaction, not from the event, which only points at it.
      const [found] = await tx.$queryRaw<{ account_id: string; month: string }[]>`
        SELECT account_id, to_char(date_trunc('month', effective_date), 'YYYY-MM-DD') AS month
        FROM transactions WHERE id = ${transactionId}::uuid AND user_id = ${userId}::uuid`;
      if (!found) throw new PermanentFailure("unknown transaction");
      await rebuildMonth(tx, userId, found.account_id, found.month);
    });
  };
}

/** Handles a completed import: rebuilds every account and month that the batch's rows sit in, once each. */
export function createImportCompletedProjector(db: PrismaClient): OutboxHandler {
  return async (event) => {
    const parsed = importEvent.safeParse(event.payload);
    if (!parsed.success) throw new PermanentFailure("malformed event");
    const { batchId, userId } = parsed.data.payload;

    await handleOnce(db, event.id, async (tx) => {
      if (!(await tx.importBatch.findFirst({ where: { id: batchId, userId }, select: { id: true } }))) {
        throw new PermanentFailure("unknown import batch");
      }
      // Sorted, so two workers rebuilding overlapping months always take the locks in the same order and cannot deadlock.
      const slots = await tx.$queryRaw<{ account_id: string; month: string }[]>`
        SELECT DISTINCT account_id, to_char(date_trunc('month', effective_date), 'YYYY-MM-DD') AS month
        FROM transactions WHERE import_batch_id = ${batchId}::uuid AND user_id = ${userId}::uuid
        ORDER BY account_id, month`;
      for (const slot of slots) await rebuildMonth(tx, userId, slot.account_id, slot.month);
    });
  };
}

/** The event types the worker routes to the consumers. A type missing here is quarantined as "no_handler". */
export function monthlyTotalsHandlers(db: PrismaClient): Record<string, OutboxHandler> {
  const transactionHandler = createMonthlyTotalsProjector(db);
  return {
    [TRANSACTION_RECORDED]: transactionHandler,
    [TRANSACTION_VOIDED]: transactionHandler,
    [CATEGORY_CHANGED]: transactionHandler,
    [IMPORT_COMPLETED]: createImportCompletedProjector(db),
  };
}
