import type { PrismaClient } from "../database/generated/client.ts";

export interface ClaimedEvent {
  id: string;
  eventType: string;
  payload: unknown;
  /** Includes this claim, so an event that keeps killing its worker still runs out of attempts. */
  attempts: number;
}

interface ClaimedRow {
  id: string;
  event_type: string;
  payload: unknown;
  attempts: number;
  available_at: Date;
}

export function createOutboxRepository(db: PrismaClient) {
  return {
    /**
     * One statement finds and marks the rows, so nothing can slip in between. SKIP LOCKED passes over rows
     * another transaction holds instead of waiting. A "processing" row whose lease ran out belongs to a dead worker.
     */
    async claim(limit: number, leaseSeconds: number): Promise<ClaimedEvent[]> {
      const rows = await db.$queryRaw<ClaimedRow[]>`
        UPDATE outbox_events
        SET status = 'processing',
            attempts = attempts + 1,
            locked_until = now() + ${leaseSeconds}::double precision * interval '1 second'
        WHERE id IN (
          SELECT id FROM outbox_events
          WHERE (status = 'pending' AND available_at <= now())
             OR (status = 'processing' AND locked_until < now())
          ORDER BY available_at, id
          LIMIT ${limit}::int
          FOR UPDATE SKIP LOCKED
        )
        RETURNING id, event_type, payload, attempts, available_at`;
      // RETURNING does not promise the order of the subquery, so sort again.
      rows.sort((a, b) => a.available_at.getTime() - b.available_at.getTime() || a.id.localeCompare(b.id));
      return rows.map((r) => ({ id: r.id, eventType: r.event_type, payload: r.payload, attempts: r.attempts }));
    },

    async markDelivered(id: string): Promise<void> {
      await db.outboxEvent.updateMany({
        where: { id, status: "processing" },
        data: { status: "delivered", lockedUntil: null, lastErrorCode: null },
      });
    },

    async retryLater(id: string, delayMs: number, errorCode: string): Promise<void> {
      await db.$executeRaw`
        UPDATE outbox_events
        SET status = 'pending',
            locked_until = NULL,
            last_error_code = ${errorCode},
            available_at = now() + ${delayMs}::double precision * interval '1 millisecond'
        WHERE id = ${id}::uuid AND status = 'processing'`;
    },

    /**
     * Deletes delivered events and inbox rows older than the retention period. Quarantined, pending and processing
     * events stay: a person has to look at them. An inbox row is only needed while a redelivery is still possible.
     */
    async prune(retentionDays: number): Promise<{ outbox: number; inbox: number }> {
      const outbox = await db.$executeRaw`
        DELETE FROM outbox_events
        WHERE status = 'delivered' AND occurred_at < now() - ${retentionDays}::double precision * interval '1 day'`;
      const inbox = await db.$executeRaw`
        DELETE FROM processed_events WHERE processed_at < now() - ${retentionDays}::double precision * interval '1 day'`;
      return { outbox, inbox };
    },

    async quarantine(id: string, errorCode: string): Promise<void> {
      await db.outboxEvent.updateMany({
        where: { id, status: "processing" },
        data: { status: "quarantined", lockedUntil: null, lastErrorCode: errorCode },
      });
    },
  };
}

export type OutboxRepository = ReturnType<typeof createOutboxRepository>;
