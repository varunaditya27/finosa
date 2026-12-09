import { z } from "zod";
import type { PrismaClient } from "../../infrastructure/database/generated/client.ts";
import { PermanentFailure, type OutboxHandler } from "../../infrastructure/messaging/outbox.worker.ts";
import { CATEGORY_CHANGED, TRANSACTION_RECORDED, TRANSACTION_VOIDED } from "../transactions/transactions.events.ts";

export const MONTHLY_TOTALS_CONSUMER = "monthly-totals";

// Extra fields are allowed so a newer producer does not break this consumer (doc 05, versioning).
const transactionEvent = z.object({
  schemaVersion: z.literal(1),
  payload: z.object({ transactionId: z.uuid(), userId: z.uuid() }),
});

/**
 * Handles every event that points at a transaction, whatever happened to it (recorded, voided, category changed):
 * the answer is the same, rebuild the months the transaction sits in from the ledger.
 *
 * Rebuilds one user, account and month of monthly_totals from the ledger. Rebuilding instead of adding means a repeat
 * or out-of-order event cannot drift the numbers. Counts posted income and expense, like the live summary.
 */
export function createMonthlyTotalsProjector(db: PrismaClient): OutboxHandler {
  return async (event) => {
    const parsed = transactionEvent.safeParse(event.payload);
    if (!parsed.success) throw new PermanentFailure("malformed event");
    const { transactionId, userId } = parsed.data.payload;

    await db.$transaction(async (tx) => {
      // The inbox row and the rebuild commit together, so a failed rebuild is retried instead of skipped.
      const inbox = await tx.processedEvent.createMany({
        data: [{ consumerName: MONTHLY_TOTALS_CONSUMER, eventId: event.id }],
        skipDuplicates: true,
      });
      if (inbox.count === 0) return;

      // The account and month come from the stored transaction, not from the event, which only points at it.
      const [found] = await tx.$queryRaw<{ account_id: string; month: string }[]>`
        SELECT account_id, to_char(date_trunc('month', effective_date), 'YYYY-MM-DD') AS month
        FROM transactions WHERE id = ${transactionId}::uuid AND user_id = ${userId}::uuid`;
      if (!found) throw new PermanentFailure("unknown transaction");
      const { account_id: accountId, month } = found;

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
    });
  };
}

/** The event types the worker routes to the projector. A type missing here is quarantined as "no_handler". */
export function monthlyTotalsHandlers(db: PrismaClient): Record<string, OutboxHandler> {
  const handler = createMonthlyTotalsProjector(db);
  return { [TRANSACTION_RECORDED]: handler, [TRANSACTION_VOIDED]: handler, [CATEGORY_CHANGED]: handler };
}
