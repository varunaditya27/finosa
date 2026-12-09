import { Prisma, type PrismaClient } from "../database/generated/client.ts";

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

export interface Backlog {
  pending: number;
  /** Pending events that already failed at least once and wait for their next try. */
  retrying: number;
  processing: number;
  quarantined: number;
  /** Age in seconds of the oldest event that is pending or processing, or null when there is none. */
  oldestUnfinishedSeconds: number | null;
  /** How full PostgreSQL's notification queue is, from 0 to 1. A full queue makes commits that send a signal fail. */
  notificationQueueUsage: number;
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

    /** Gives claimed events back untouched, undoing the attempt the claim counted, so they are not charged for it. */
    async release(ids: string[]): Promise<void> {
      if (ids.length === 0) return;
      await db.$executeRaw`
        UPDATE outbox_events SET status = 'pending', locked_until = NULL, attempts = attempts - 1
        WHERE id IN (${Prisma.join(ids)}) AND status = 'processing'`;
    },

    /** Delivered rows are left out of the filter on purpose, so this stays cheap however many of them there are. */
    async backlog(): Promise<Backlog> {
      const [row] = await db.$queryRaw<
        { pending: bigint; retrying: bigint; processing: bigint; quarantined: bigint; oldest: number | null }[]
      >`
        SELECT count(*) FILTER (WHERE status = 'pending') AS pending,
               count(*) FILTER (WHERE status = 'pending' AND attempts > 0) AS retrying,
               count(*) FILTER (WHERE status = 'processing') AS processing,
               count(*) FILTER (WHERE status = 'quarantined') AS quarantined,
               extract(epoch FROM now() - min(occurred_at) FILTER (WHERE status IN ('pending', 'processing')))::float8 AS oldest
        FROM outbox_events WHERE status IN ('pending', 'processing', 'quarantined')`;
      const [queue] = await db.$queryRaw<{ usage: number }[]>`SELECT pg_notification_queue_usage()::float8 AS usage`;
      return {
        pending: Number(row!.pending),
        retrying: Number(row!.retrying),
        processing: Number(row!.processing),
        quarantined: Number(row!.quarantined),
        oldestUnfinishedSeconds: row!.oldest,
        notificationQueueUsage: queue!.usage,
      };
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

    async listQuarantined(): Promise<{ id: string; eventType: string; attempts: number; lastErrorCode: string | null; occurredAt: Date }[]> {
      const rows = await db.outboxEvent.findMany({ where: { status: "quarantined" }, orderBy: [{ occurredAt: "asc" }, { id: "asc" }] });
      return rows.map((r) => ({ id: r.id, eventType: r.eventType, attempts: r.attempts, lastErrorCode: r.lastErrorCode, occurredAt: r.occurredAt }));
    },

    /**
     * Puts quarantined events back as new and due now, with a fresh set of attempts, for after the cause is fixed.
     * Only quarantined rows are touched. With no ids, every quarantined event is put back. Returns how many.
     */
    async requeue(ids?: string[]): Promise<number> {
      const { count } = await db.outboxEvent.updateMany({
        where: { status: "quarantined", ...(ids ? { id: { in: ids } } : {}) },
        data: { status: "pending", attempts: 0, availableAt: new Date(), lockedUntil: null },
      });
      return count;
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
