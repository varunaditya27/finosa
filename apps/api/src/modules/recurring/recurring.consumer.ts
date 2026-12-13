import { z } from "zod";
import { Prisma, type PrismaClient } from "../../infrastructure/database/generated/client.ts";
import { PermanentFailure, type OutboxHandler } from "../../infrastructure/messaging/outbox.worker.ts";
import { amountMinorSchema } from "../../shared/money.ts";
import { IMPORT_COMPLETED } from "../imports/imports.events.ts";
import { TRANSACTION_RECORDED } from "../transactions/transactions.events.ts";

export const RECURRING_DETECTION_CONSUMER = "recurring-detection";

// Asking costs a network call per payee, and most payees have one or two payments. Keep this equal to MIN_PAYMENTS in
// ml/finosa_ml/recurring.py: if the service wants fewer, this hides patterns it could find; if more, it only wastes calls.
const MIN_PAYMENTS_TO_ASK = 3;
const WINDOW_MONTHS = 12;
// The service refuses more than this in one request.
const MAX_PAYMENTS = 1000;

// Extra fields are allowed so a newer producer does not break this consumer (doc 05, versioning).
const transactionEvent = z.object({
  schemaVersion: z.literal(1),
  payload: z.object({ transactionId: z.uuid(), userId: z.uuid() }),
});
const importEvent = z.object({
  schemaVersion: z.literal(1),
  payload: z.object({ batchId: z.uuid(), userId: z.uuid() }),
});

const candidateSchema = z.object({
  frequency: z.enum(["weekly", "monthly"]),
  typicalAmountMinor: amountMinorSchema,
  lastDate: z.iso.date(),
  nextExpectedDate: z.iso.date(),
  occurrences: z.number().int().positive(),
  confidence: z.number().min(0).max(1),
  reason: z.string(),
  model: z.string(),
  modelVersion: z.string(),
});
type Candidate = z.infer<typeof candidateSchema>;
const replySchema = z.object({ candidate: candidateSchema.nullable() });

export type Target = { kind: "income" | "expense"; payeeKey: string };
type Found = Target & { label: string; candidate: Candidate };

/** One payee's posted payments, newest first, within a year of the newest one. Exported so the scale benchmark runs this exact query. */
export const paymentsOfPayee = (db: PrismaClient, userId: string, { kind, payeeKey }: Target) =>
  db.$queryRaw<{ date: string; amount: string; description: string | null }[]>`
    WITH payee AS (
      SELECT id, effective_date, amount_minor, description FROM transactions
      WHERE user_id = ${userId}::uuid AND kind = ${kind}::transaction_kind AND payee_key = ${payeeKey} AND status = 'posted')
    SELECT to_char(effective_date, 'YYYY-MM-DD') AS date, amount_minor::text AS amount, description
    FROM payee
    WHERE effective_date > (SELECT max(effective_date) FROM payee) - ${`${WINDOW_MONTHS} months`}::interval
    ORDER BY effective_date DESC, id DESC
    LIMIT ${MAX_PAYMENTS}`;

export function recurringDetectionHandlers(db: PrismaClient, options: { url: string; secret: string; timeoutMs: number }): Record<string, OutboxHandler> {
  const alreadyHandled = async (eventId: string) =>
    (await db.processedEvent.findUnique({ where: { consumerName_eventId: { consumerName: RECURRING_DETECTION_CONSUMER, eventId } } })) !== null;

  // An unreachable or failing service throws an ordinary error, so the outbox retries later. A reply we can never use
  // throws PermanentFailure, because retrying would get the same reply.
  async function ask(payments: { date: string; amountMinor: string }[]): Promise<Candidate | null> {
    const res = await fetch(new URL("/recurring/detect", options.url), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${options.secret}` },
      body: JSON.stringify({ payments }),
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    // 401 means the secret is wrong. That is fixed in settings, so the event must wait for the fix, not be given up on.
    if (res.status >= 500 || res.status === 401) throw new Error(`ML service answered ${res.status}`);
    if (!res.ok) throw new PermanentFailure(`ML service rejected the request (${res.status})`);
    const parsed = replySchema.safeParse(await res.json().catch(() => null));
    if (!parsed.success) throw new PermanentFailure("ML service answered an unexpected shape");
    return parsed.data.candidate;
  }

  async function detect(userId: string, targets: Target[]): Promise<Found[]> {
    const found: Found[] = [];
    for (const target of targets) {
      const payments = await paymentsOfPayee(db, userId, target);
      if (payments.length < MIN_PAYMENTS_TO_ASK) continue;
      const candidate = await ask(payments.map((p) => ({ date: p.date, amountMinor: p.amount })));
      if (candidate) found.push({ ...target, label: payments[0]!.description ?? target.payeeKey, candidate });
    }
    return found;
  }

  /**
   * Records the event as handled and stores what was found, in one short database transaction. A candidate the user
   * dismissed is never touched again; a pending or confirmed one gets the new numbers and keeps its status.
   */
  const save = (eventId: string, userId: string, found: Found[]) =>
    db.$transaction(async (tx) => {
      const inbox = await tx.processedEvent.createMany({
        data: [{ consumerName: RECURRING_DETECTION_CONSUMER, eventId }],
        skipDuplicates: true,
      });
      if (inbox.count === 0) return;
      for (const { kind, payeeKey, label, candidate: c } of found) {
        await tx.$executeRaw`
          INSERT INTO recurring_candidates (user_id, kind, payee_key, label, frequency, typical_amount_minor, last_date,
            next_expected_date, occurrences, confidence, reason, model, model_version)
          VALUES (${userId}::uuid, ${kind}::transaction_kind, ${payeeKey}, ${label}, ${c.frequency}::frequency,
            ${c.typicalAmountMinor.toString()}::bigint, ${c.lastDate}::date, ${c.nextExpectedDate}::date, ${c.occurrences},
            ${c.confidence}, ${c.reason}, ${c.model}, ${c.modelVersion})
          ON CONFLICT (user_id, kind, payee_key) DO UPDATE SET
            label = EXCLUDED.label, frequency = EXCLUDED.frequency, typical_amount_minor = EXCLUDED.typical_amount_minor,
            last_date = EXCLUDED.last_date, next_expected_date = EXCLUDED.next_expected_date,
            occurrences = EXCLUDED.occurrences, confidence = EXCLUDED.confidence, reason = EXCLUDED.reason,
            model = EXCLUDED.model, model_version = EXCLUDED.model_version, updated_at = now()
          WHERE recurring_candidates.status <> 'dismissed'`;
      }
    });

  const onRecorded: OutboxHandler = async (event) => {
    const parsed = transactionEvent.safeParse(event.payload);
    if (!parsed.success) throw new PermanentFailure("malformed event");
    const { transactionId, userId } = parsed.data.payload;
    if (await alreadyHandled(event.id)) return;

    const row = await db.transaction.findFirst({ where: { id: transactionId, userId }, select: { kind: true, status: true, payeeKey: true } });
    if (!row) throw new PermanentFailure("unknown transaction");
    const targets: Target[] =
      row.status === "posted" && row.payeeKey && (row.kind === "income" || row.kind === "expense") ? [{ kind: row.kind, payeeKey: row.payeeKey }] : [];
    await save(event.id, userId, await detect(userId, targets));
  };

  const onImport: OutboxHandler = async (event) => {
    const parsed = importEvent.safeParse(event.payload);
    if (!parsed.success) throw new PermanentFailure("malformed event");
    const { batchId, userId } = parsed.data.payload;
    if (await alreadyHandled(event.id)) return;

    if (!(await db.importBatch.findFirst({ where: { id: batchId, userId }, select: { id: true } }))) {
      throw new PermanentFailure("unknown import batch");
    }
    const targets = await db.$queryRaw<Target[]>`
      SELECT DISTINCT kind::text AS kind, payee_key AS "payeeKey" FROM transactions
      WHERE import_batch_id = ${batchId}::uuid AND user_id = ${userId}::uuid AND status = 'posted' AND payee_key IS NOT NULL
      ORDER BY kind, "payeeKey"`;
    await save(event.id, userId, await detect(userId, targets));
  };

  return { [TRANSACTION_RECORDED]: onRecorded, [IMPORT_COMPLETED]: onImport };
}
