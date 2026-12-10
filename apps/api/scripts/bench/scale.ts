// Scale benchmark for the M7 features. Run: npm run bench:scale -- <phase> [options]
// Needs the throwaway database (scripts/bench/scale-db.sh start) filled by npm run bench:scale:seed.
// Phases: sizes | lookups | rekey | convert | rulechange | lists | load | paced | wait | import
// Every number is from one laptop with a local database, invented data and no network latency (doc 05, section 18).
import { readFileSync } from "node:fs";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../src/infrastructure/database/generated/client.ts";
import { DEV_USER_ID, seedDatabase } from "../../src/infrastructure/database/seed.ts";
import { createAccountRepository } from "../../src/modules/accounts/accounts.repository.ts";
import { createAccountService } from "../../src/modules/accounts/accounts.service.ts";
import { createImportRepository } from "../../src/modules/imports/imports.repository.ts";
import { createImportService } from "../../src/modules/imports/imports.service.ts";
import { backfillPayeeKey } from "../../src/modules/recurring/backfill-payee-key.ts";
import { paymentsOfPayee } from "../../src/modules/recurring/recurring.consumer.ts";
import { createRecurringRepository } from "../../src/modules/recurring/recurring.repository.ts";
import { createSuggestionRepository } from "../../src/modules/suggestions/suggestions.repository.ts";
import { createTransactionRepository } from "../../src/modules/transactions/transactions.repository.ts";
import { createTransactionService } from "../../src/modules/transactions/transactions.service.ts";
import { createPool, percentile, scaleUrl, sleep } from "./scale-common.ts";

const flag = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1]!;
};
const pool = createPool(8);
// The Prisma pool must be larger than the largest concurrency below, or the pool becomes the thing being measured.
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: scaleUrl(), max: 40 }) });
const now = () => performance.now();

async function runPool<T>(items: T[], concurrency: number, fn: (item: T, i: number) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next < items.length) {
        const i = next++;
        await fn(items[i]!, i);
      }
    }),
  );
}

const stats = (label: string, ms: number[], wallMs: number) => ({
  scenario: label,
  n: ms.length,
  "per second": Math.round((ms.length / wallMs) * 1000),
  "p50 ms": percentile(ms, 0.5).toFixed(1),
  "p95 ms": percentile(ms, 0.95).toFixed(1),
  "p99 ms": percentile(ms, 0.99).toFixed(1),
  "max ms": Math.max(...ms).toFixed(1),
});

async function timeAll<T>(label: string, items: T[], concurrency: number, fn: (item: T) => Promise<unknown>) {
  const ms: number[] = [];
  const start = now();
  await runPool(items, concurrency, async (item) => {
    const t = now();
    await fn(item);
    ms.push(now() - t);
  });
  return stats(label, ms, now() - start);
}

async function sizes() {
  const { rows } = await pool.query(`
    SELECT c.relname AS name, c.relkind AS kind, pg_size_pretty(pg_total_relation_size(c.oid)) AS "total with indexes",
           pg_size_pretty(pg_relation_size(c.oid)) AS "table only", c.reltuples::bigint AS "rows (estimate)"
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname NOT LIKE 'bench_%' AND c.relname NOT LIKE '\\_prisma%'
    ORDER BY pg_total_relation_size(c.oid) DESC LIMIT 8`);
  console.table(rows);
  const idx = await pool.query(`SELECT indexrelname AS index, pg_size_pretty(pg_relation_size(indexrelid)) AS size
    FROM pg_stat_user_indexes WHERE relname = 'transactions' ORDER BY pg_relation_size(indexrelid) DESC`);
  console.table(idx.rows);
}

async function lookups() {
  const sample = async (n: number) =>
    (
      await pool.query<{ user_id: string; payee_key: string }>(
        `WITH s AS (SELECT id FROM bench_users ORDER BY random() LIMIT $1)
         SELECT s.id AS user_id, p.payee_key FROM s CROSS JOIN LATERAL (
           SELECT payee_key FROM transactions WHERE user_id = s.id AND kind = 'expense' AND payee_key IS NOT NULL AND status = 'posted'
           GROUP BY payee_key HAVING count(*) >= 3 ORDER BY random() LIMIT 1) p`,
        [n],
      )
    ).rows;
  const rows = [];
  // A fresh random sample per pass, so a later pass does not simply re-read what an earlier one cached.
  for (const [concurrency, n] of [[1, 3000], [16, 20000], [32, 20000]] as const) {
    const targets = await sample(n);
    rows.push(await timeAll(`payee lookup, ${concurrency} at once`, targets, concurrency, (t) => paymentsOfPayee(db, t.user_id, { kind: "expense", payeeKey: t.payee_key })));
  }
  console.table(rows);
  const t = (await sample(1))[0]!;
  // This SQL is a copy of the one in recurring.consumer.ts, used only to show the plan.
  const plan = await pool.query(
    `EXPLAIN (ANALYZE, BUFFERS) WITH payee AS (SELECT id, effective_date, amount_minor, description FROM transactions
       WHERE user_id = $1::uuid AND kind = 'expense'::transaction_kind AND payee_key = $2 AND status = 'posted')
     SELECT description FROM payee WHERE effective_date > (SELECT max(effective_date) FROM payee) - '12 months'::interval
     ORDER BY effective_date DESC, id DESC LIMIT 1000`,
    [t.user_id, t.payee_key],
  );
  console.log(plan.rows.map((r) => r["QUERY PLAN"]).filter((l: string) => /Index|Scan|Buffers|Execution|Planning/.test(l)).join("\n"));
}

async function rekey() {
  const sql = readFileSync(new URL("../../prisma/migrations/20261210130000_add_payee_key/migration.sql", import.meta.url), "utf8");
  const add = /ALTER TABLE "transactions" ADD COLUMN "payee_key"[^;]*;/.exec(sql)?.[0];
  const index = /CREATE INDEX "transactions_payee_key_idx"[^;]*;/.exec(sql)?.[0];
  if (!add || !index) throw new Error("could not find the payee_key statements in the migration");
  const probe = createPool(2);
  const timed = async (label: string, statement: string, probes: [string, string][]) => {
    const start = now();
    const running = pool.query(statement);
    await sleep(2000);
    const waits: Record<string, string> = {};
    await Promise.all(probes.map(async ([name, q]) => { const t = now(); await probe.query(q); waits[name] = `${((now() - t) / 1000).toFixed(1)} s`; }));
    await running;
    return { step: label, "took (s)": ((now() - start) / 1000).toFixed(1), "a request that arrived 2 s in waited for": JSON.stringify(waits) };
  };
  const rows = [];
  const t0 = now();
  await pool.query('ALTER TABLE "transactions" DROP COLUMN "payee_key"');
  rows.push({ step: "drop the column (and its index)", "took (s)": ((now() - t0) / 1000).toFixed(1), "a request that arrived 2 s in waited for": "n/a" });
  rows.push(await timed("add the generated column (rewrites every row)", add, [["read", "SELECT id FROM transactions LIMIT 1"]]));
  rows.push(await timed("build the index", index, [
    ["read", "SELECT id FROM transactions LIMIT 1"],
    ["write", "UPDATE transactions SET description = description WHERE id = (SELECT id FROM transactions LIMIT 1)"],
  ]));
  console.table(rows);
  await probe.end();
}

const migration = (name: string) => readFileSync(new URL(`../../prisma/migrations/${name}/migration.sql`, import.meta.url), "utf8");

/** Runs one read and one write 1 s into a long statement and reports how long each waited. */
async function probedStatement(statement: string) {
  const probe = createPool(2);
  const start = now();
  const running = pool.query(statement);
  await sleep(1000);
  const waits: Record<string, string> = {};
  for (const [name, q] of [["read", "SELECT id FROM transactions LIMIT 1"], ["write", "UPDATE transactions SET amount_minor = amount_minor WHERE id = (SELECT id FROM transactions LIMIT 1)"]] as const) {
    const t = now();
    await probe.query(q);
    waits[name] = `${((now() - t) / 1000).toFixed(2)} s`;
  }
  await running;
  await probe.end();
  return { took: `${((now() - start) / 1000).toFixed(1)} s`, waits };
}

async function convert() {
  console.log("payee_key becomes a plain column with a trigger:", await probedStatement(migration("20261210150000_payee_key_plain_column")));
}

async function rulechange() {
  const original = /CREATE FUNCTION clean_payee[\s\S]*?\$\$;/.exec(migration("20261210130000_add_payee_key"))?.[0];
  if (!original || !original.includes("|kochi)")) throw new Error("could not find clean_payee in the migration");
  const changed = original.replace("CREATE FUNCTION", "CREATE OR REPLACE FUNCTION").replace("|kochi)", "|kochi|india|postpaid|tiffin|wash)");
  const size = async () => (await pool.query("SELECT pg_size_pretty(pg_relation_size('transactions')) AS t, pg_size_pretty(pg_relation_size('transactions_payee_key_idx')) AS i")).rows[0];
  console.log("before:", await size());
  let t = now();
  await pool.query(changed);
  console.log(`replace clean_payee: ${((now() - t) / 1000).toFixed(2)} s`);
  t = now();
  const stale = (await pool.query("SELECT count(*) AS n FROM transactions WHERE payee_key IS DISTINCT FROM payee_key_of(kind, merchant, description)")).rows[0]!.n;
  console.log(`rows whose key the new rule changes: ${stale} (counting them took ${((now() - t) / 1000).toFixed(1)} s, a full scan)`);

  // Readers and writers keep going while the backfill runs: the payee lookup, and an edit to a random row.
  const ids = (await pool.query<{ id: string; user_id: string; payee_key: string }>("SELECT id, user_id, payee_key FROM transactions TABLESAMPLE SYSTEM (0.05) WHERE payee_key IS NOT NULL AND kind = 'expense' LIMIT 20000")).rows;
  const reads: number[] = [], writes: number[] = [];
  let running = true;
  const worker = async (write: boolean) => {
    while (running) {
      const r = ids[Math.floor(Math.random() * ids.length)]!;
      const began = now();
      if (write) await pool.query("UPDATE transactions SET description = description WHERE id = $1", [r.id]);
      else await paymentsOfPayee(db, r.user_id, { kind: "expense", payeeKey: r.payee_key });
      (write ? writes : reads).push(now() - began);
      await sleep(5);
    }
  };
  const probes = Promise.all([worker(true), worker(true), worker(false), worker(false)]);
  t = now();
  let batches = 0;
  const changedRows = await backfillPayeeKey(db, { batchSize: Number(flag("batch", "5000")), onBatch: () => { if (++batches % 200 === 0) console.log(`  ${batches} batches, ${Math.round((now() - t) / 1000)} s`); } });
  const took = (now() - t) / 1000;
  running = false;
  await probes;
  console.log(`backfill: ${changedRows} rows changed in ${took.toFixed(0)} s (${batches} batches of ${flag("batch", "5000")})`);
  console.table([stats("edit one transaction during the backfill", writes, took * 1000), stats("payee lookup during the backfill", reads, took * 1000)]);
  console.log("after:", await size());
  console.log("stale rows left:", (await pool.query("SELECT count(*) AS n FROM transactions WHERE payee_key IS DISTINCT FROM payee_key_of(kind, merchant, description)")).rows[0]!.n);
}

async function lists() {
  await seedDatabase(db);
  const have = (await pool.query("SELECT (SELECT count(*) FROM category_suggestions) AS s, (SELECT count(*) FROM recurring_candidates) AS c")).rows[0]!;
  if (Number(have.s) === 0) {
    console.log("seeding suggestions for about 5% of all transactions, and a candidate for each user's monthly payees (a few minutes)");
    await pool.query(`INSERT INTO category_suggestions (user_id, transaction_id, category_id, confidence, reason, model, model_version)
      SELECT t.user_id, t.id, c.id, 0.6, 'description contains "swiggy"', 'rules', '1'
      FROM transactions t TABLESAMPLE BERNOULLI (5) JOIN categories c ON c.user_id = t.user_id AND c.name = 'Food and groceries' AND c.kind = 'expense'
      WHERE t.kind = 'expense'`);
    await pool.query(`INSERT INTO recurring_candidates (user_id, kind, payee_key, label, frequency, typical_amount_minor, last_date, next_expected_date, occurrences, confidence, reason, model, model_version)
      SELECT user_id, 'expense', payee_key, max(description), 'monthly', min(amount_minor), max(effective_date), max(effective_date) + 30, count(*)::int, 0.9, 'seeded', 'rules', '1'
      FROM transactions WHERE kind = 'expense' AND payee_key IS NOT NULL GROUP BY user_id, payee_key HAVING count(*) BETWEEN 10 AND 13`);
  }
  // One user with a very long backlog: 10,000 uncategorized transactions, each with a pending suggestion, and 10,000 candidates.
  const acct = await db.account.upsert({
    where: { id: "00000000-0000-7000-8000-0000000000aa" },
    update: {},
    create: { id: "00000000-0000-7000-8000-0000000000aa", userId: DEV_USER_ID, name: "Backlog", type: "bank", openingBalanceMinor: 0n, openingBalanceDate: new Date("2025-01-01") },
  });
  if ((await db.categorySuggestion.count({ where: { userId: DEV_USER_ID } })) === 0) {
    await pool.query(`INSERT INTO transactions (user_id, account_id, kind, amount_minor, effective_date, description, status, origin)
      SELECT $1, $2, 'expense', 10000 + g, date '2026-01-01' + (g % 300), 'SWIGGY ' || g, 'posted', 'manual' FROM generate_series(1, 10000) g`, [DEV_USER_ID, acct.id]);
    await pool.query(`INSERT INTO category_suggestions (user_id, transaction_id, category_id, confidence, reason, model, model_version)
      SELECT t.user_id, t.id, (SELECT id FROM categories WHERE user_id = t.user_id AND name = 'Food and groceries'), 0.6, 'description contains "swiggy"', 'rules', '1'
      FROM transactions t WHERE t.user_id = $1`, [DEV_USER_ID]);
    await pool.query(`INSERT INTO recurring_candidates (user_id, kind, payee_key, label, frequency, typical_amount_minor, last_date, next_expected_date, occurrences, confidence, reason, model, model_version)
      SELECT $1, 'expense', 'payee ' || g, 'PAYEE ' || g, 'monthly', 10000, date '2026-11-01', date '2026-12-01' + (g % 60), 5, 0.7, 'seeded', 'rules', '1' FROM generate_series(1, 10000) g`, [DEV_USER_ID]);
  }
  await pool.query("ANALYZE category_suggestions; ANALYZE recurring_candidates; ANALYZE transactions");
  const counts = (await pool.query("SELECT (SELECT count(*) FROM category_suggestions) AS suggestions, (SELECT count(*) FROM recurring_candidates) AS candidates")).rows[0];
  console.log("rows now:", counts);

  const suggestions = createSuggestionRepository(db);
  const recurring = createRecurringRepository(db);
  const users = (await pool.query<{ id: string }>("SELECT id FROM bench_users ORDER BY random() LIMIT 3000")).rows.map((r) => r.id);
  const heavy = Array.from({ length: 300 }, () => DEV_USER_ID);
  console.table([
    await timeAll("suggestions list, typical user, 16 at once", users, 16, (id) => suggestions.listPending(id)),
    await timeAll("suggestions list, 10,000-row backlog, 16 at once", heavy, 16, (id) => suggestions.listPending(id)),
    await timeAll("candidates list, typical user, 16 at once", users, 16, (id) => recurring.list(id, "pending")),
    await timeAll("candidates list, 10,000-row backlog, 16 at once", heavy, 16, (id) => recurring.list(id, "pending")),
  ]);
}

type Target = { user_id: string; account_id: string; description: string };
const services = () => {
  const accounts = createAccountService(createAccountRepository(db));
  return { transactions: createTransactionService({ transactions: createTransactionRepository(db), accounts }), imports: createImportService({ imports: createImportRepository(db), accounts }) };
};

async function loadTargets(n: number): Promise<Target[]> {
  return (
    await pool.query<Target>(
      `SELECT s.id AS user_id, s.account_id, p.description
       FROM (SELECT id, account_id FROM bench_users ORDER BY random() LIMIT $1) s
       CROSS JOIN LATERAL (
         SELECT description FROM transactions
         WHERE user_id = s.id AND kind = 'expense' AND payee_key IN (
           SELECT payee_key FROM transactions WHERE user_id = s.id AND kind = 'expense' AND payee_key IS NOT NULL GROUP BY payee_key HAVING count(*) >= 3 LIMIT 1)
         ORDER BY effective_date DESC LIMIT 1) p`,
      [n],
    )
  ).rows;
}

/** Records new transactions through the real service. 60% pay a payee the user already pays (so the Python service is asked), 40% are one-offs. */
async function record(events: number, concurrency: number, ratePerSecond?: number) {
  const { transactions } = services();
  const targets = await loadTargets(10_000);
  const run = Date.now();
  const since = (await pool.query("SELECT now() AS t")).rows[0]!.t as Date;
  const ids = Array.from({ length: events }, (_, i) => i);
  const start = now();
  const ms: number[] = [];
  await runPool(ids, concurrency, async (i) => {
    if (ratePerSecond) await sleep(Math.max(0, (i / ratePerSecond) * 1000 - (now() - start)));
    const t = targets[i % targets.length]!;
    const repeat = i % 10 < 6;
    const began = now();
    await transactions.record(t.user_id, `scale-${run}-${i}`, {
      accountId: t.account_id,
      kind: "expense",
      amountMinor: 64900n,
      effectiveDate: `2026-12-${String(11 + (i % 18)).padStart(2, "0")}`,
      description: repeat ? t.description : `ZOMATO ORDER ${Math.floor(Math.random() * 1e6)}`,
      categoryId: null,
    });
    ms.push(now() - began);
  });
  console.table([stats(`record ${events} transactions through the service${ratePerSecond ? `, paced at ${ratePerSecond}/s` : ""}`, ms, now() - start)]);
  console.log(`since: ${since.toISOString()}`);
  return since;
}

async function wait(since: Date) {
  const pending = async () =>
    Number((await pool.query("SELECT count(*) AS n FROM outbox_events WHERE occurred_at > $1 AND status IN ('pending','processing')", [since])).rows[0]!.n);
  let last = 0;
  for (let left = await pending(); left > 0; left = await pending()) {
    if (Date.now() - last > 5000) { console.log(`  ${left} events still waiting`); last = Date.now(); }
    await sleep(1000);
  }
  const { rows } = await pool.query<{ latency: number }>(
    `SELECT extract(epoch FROM (max(p.processed_at) - e.occurred_at)) * 1000 AS latency
     FROM outbox_events e JOIN processed_events p ON p.event_id = e.id
     WHERE e.occurred_at > $1 AND e.event_type = 'transaction.recorded.v1' GROUP BY e.id, e.occurred_at`,
    [since],
  );
  const span = (await pool.query("SELECT extract(epoch FROM (max(p.processed_at) - min(e.occurred_at))) AS s FROM outbox_events e JOIN processed_events p ON p.event_id = e.id WHERE e.occurred_at > $1", [since])).rows[0]!.s as number;
  const ms = rows.map((r) => Number(r.latency));
  console.table([stats("saved to fully handled (all three consumers)", ms, span * 1000)]);
  console.table((await pool.query("SELECT status, count(*) AS events, max(attempts) AS max_attempts FROM outbox_events WHERE occurred_at > $1 GROUP BY status", [since])).rows);
  console.table((await pool.query("SELECT consumer_name, count(*) AS handled FROM processed_events WHERE processed_at > $1 GROUP BY 1 ORDER BY 1", [since])).rows);
}

async function importPhase() {
  const { imports } = services();
  const user = (await pool.query<{ id: string }>("INSERT INTO users (id) VALUES (uuidv7()) RETURNING id")).rows[0]!.id;
  const account = (await pool.query<{ id: string }>("INSERT INTO accounts (user_id, name, type, opening_balance_minor, opening_balance_date) VALUES ($1, 'Import test', 'bank', 0, date '2025-01-01') RETURNING id", [user])).rows[0]!.id;
  await pool.query(`INSERT INTO categories (user_id, name, kind) VALUES ($1,'Food and groceries','expense'),($1,'Shopping','expense'),($1,'Salary','income')`, [user]);
  // Names use letters only, because digits are dropped from a payee key; 1,000 different payees, three earlier payments each.
  const name = (i: number) => `SHOP ${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + (Math.floor(i / 26) % 26))}${String.fromCharCode(65 + (Math.floor(i / 676) % 26))} STORES`;
  const values = Array.from({ length: 1000 }, (_, i) => i).flatMap((i) => [1, 2, 3].map((m) => `('${user}','${account}','expense',${50000 + i},date '2026-${String(8 + m).padStart(2, "0")}-05','${name(i)}','posted','csv')`));
  await pool.query(`INSERT INTO transactions (user_id, account_id, kind, amount_minor, effective_date, description, status, origin) VALUES ${values.join(",")}`);
  const csv = ["date,description,amount,direction", ...Array.from({ length: 1000 }, (_, i) => `2026-12-05,${name(i)},${((50000 + i) / 100).toFixed(2)},expense`)].join("\n");
  const since = (await pool.query("SELECT now() AS t")).rows[0]!.t as Date;
  const t = now();
  const batch = await imports.commit(user, `scale-import-${Date.now()}`, { accountId: account, csv, keepLines: Array.from({ length: 1000 }, (_, i) => i + 2) });
  console.log(`import committed in ${((now() - t) / 1000).toFixed(1)} s (${batch.importedCount} rows). Waiting for the worker.`);
  const done = async () =>
    (await pool.query("SELECT count(*) AS n FROM processed_events WHERE consumer_name = 'recurring-detection' AND event_id IN (SELECT id FROM outbox_events WHERE event_type = 'import.completed.v1' AND occurred_at > $1)", [since])).rows[0]!.n;
  const waited = now();
  while (Number(await done()) === 0 && now() - waited < 300_000) await sleep(500);
  const r = (await pool.query(
    `SELECT e.status, e.attempts, extract(epoch FROM (p.processed_at - e.occurred_at)) AS seconds
     FROM outbox_events e LEFT JOIN processed_events p ON p.event_id = e.id AND p.consumer_name = 'recurring-detection'
     WHERE e.event_type = 'import.completed.v1' AND e.occurred_at > $1`, [since])).rows;
  console.table(r);
  console.log("candidates created:", (await pool.query("SELECT count(*) AS n FROM recurring_candidates WHERE user_id = $1", [user])).rows[0]!.n, "(lease is 30 s; attempts above 1 means the event was claimed again)");
}

const phase = process.argv[2];
try {
  if (phase === "sizes") await sizes();
  else if (phase === "lookups") await lookups();
  else if (phase === "rekey") await rekey();
  else if (phase === "convert") await convert();
  else if (phase === "rulechange") await rulechange();
  else if (phase === "lists") await lists();
  else if (phase === "load") await record(Number(flag("events", "50000")), Number(flag("concurrency", "16")));
  else if (phase === "paced") await wait(await record(Number(flag("rate", "50")) * Number(flag("seconds", "60")), 16, Number(flag("rate", "50"))));
  else if (phase === "wait") await wait(new Date(flag("since", "1970-01-01")));
  else if (phase === "import") await importPhase();
  else console.log("usage: npm run bench:scale -- sizes | lookups | rekey | convert | rulechange [--batch N] | lists | load [--events N] | paced [--rate R --seconds S] | wait --since ISO | import");
} finally {
  await db.$disconnect();
  await pool.end();
}
