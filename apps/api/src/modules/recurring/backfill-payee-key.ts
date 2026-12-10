import type { PrismaClient } from "../../infrastructure/database/generated/client.ts";

/**
 * Recomputes payee_key for every row whose stored key differs from what the current rules give. Run it after a migration
 * that replaces clean_payee. It walks the table in primary-key order, one short statement per batch, so it never holds a
 * lock for long and can be stopped and run again. Returns how many rows it changed.
 */
export async function backfillPayeeKey(db: PrismaClient, opts: { batchSize: number; onBatch?: (changed: number) => void }) {
  let last = "00000000-0000-0000-0000-000000000000";
  let total = 0;
  for (;;) {
    const [row] = await db.$queryRaw<{ last: string | null; changed: bigint }[]>`
      WITH batch AS (
        SELECT id FROM transactions WHERE id > ${last}::uuid ORDER BY id LIMIT ${opts.batchSize}
      ), updated AS (
        UPDATE transactions t SET payee_key = payee_key_of(t.kind, t.merchant, t.description)
        FROM batch WHERE t.id = batch.id AND t.payee_key IS DISTINCT FROM payee_key_of(t.kind, t.merchant, t.description)
        RETURNING 1
      )
      SELECT (SELECT id::text FROM batch ORDER BY id DESC LIMIT 1) AS last, (SELECT count(*) FROM updated) AS changed`;
    if (!row?.last) return total;
    last = row.last;
    total += Number(row.changed);
    opts.onBatch?.(Number(row.changed));
  }
}
