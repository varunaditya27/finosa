// Crash drill with several real worker processes. Run: npm run drill:workers -- --workers 4 --transactions 6000 --kill
// --accounts N spreads the transactions over N accounts. With 1, every rebuild contends for the same two month locks.
// Records transactions through the real service while workers drain the outbox, optionally hard-kills one worker and
// restarts it, then checks that everything was delivered once and monthly_totals matches the ledger.
// It truncates the database, so it only runs against finosa_test (TEST_DATABASE_URL). Exits 1 if any check fails.
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createPrismaClient } from "../../src/infrastructure/database/client.ts";
import { DEV_USER_ID, seedDatabase } from "../../src/infrastructure/database/seed.ts";
import { createOutboxRepository } from "../../src/infrastructure/messaging/outbox.repository.ts";
import { createAccountRepository } from "../../src/modules/accounts/accounts.repository.ts";
import { createAccountService } from "../../src/modules/accounts/accounts.service.ts";
import { findDifferences } from "../../src/modules/summaries/monthly-totals.reconcile.ts";
import { createTransactionRepository } from "../../src/modules/transactions/transactions.repository.ts";
import { createTransactionService } from "../../src/modules/transactions/transactions.service.ts";

const { values } = parseArgs({
  options: { workers: { type: "string", default: "4" }, transactions: { type: "string", default: "6000" }, accounts: { type: "string", default: "1" }, kill: { type: "boolean", default: false } },
});
const workerCount = Number(values.workers);
const total = Number(values.transactions);
const accountCount = Number(values.accounts);
const url = process.env.TEST_DATABASE_URL;
if (!url || new URL(url).pathname !== "/finosa_test") throw new Error("TEST_DATABASE_URL must point at the finosa_test database");

const db = createPrismaClient(url);
const outbox = createOutboxRepository(db);
const service = createTransactionService({
  transactions: createTransactionRepository(db),
  accounts: createAccountService(createAccountRepository(db)),
});
const workerEntry = fileURLToPath(new URL("../../src/worker.ts", import.meta.url));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Worker {
  child: ChildProcess;
  label: string;
  batches: number;
  events: number;
}
const workers: Worker[] = [];

function startWorker(label: string): Worker {
  const child = spawn(process.execPath, ["--import", "tsx", workerEntry], {
    env: { ...process.env, DATABASE_URL: url, LOG_LEVEL: "debug" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const worker: Worker = { child, label, batches: 0, events: 0 };
  createInterface({ input: child.stdout! }).on("line", (line) => {
    try {
      const entry = JSON.parse(line) as { msg?: string; claimed?: number };
      if (entry.msg === "claimed a batch") {
        worker.batches++;
        worker.events += entry.claimed ?? 0;
      }
    } catch {
      // not a log line
    }
  });
  workers.push(worker);
  return worker;
}

async function stopAll(): Promise<(number | null)[]> {
  const running = workers.filter((w) => w.child.exitCode === null && w.child.signalCode === null);
  for (const w of running) w.child.kill("SIGTERM");
  return Promise.all(running.map(async (w) => (await once(w.child, "exit"))[0] as number | null));
}

await db.$executeRaw`TRUNCATE users, outbox_events, processed_events CASCADE`;
await seedDatabase(db);
const accountIds = await Promise.all(
  Array.from({ length: accountCount }, (_, i) =>
    db.account.create({ data: { userId: DEV_USER_ID, name: `Drill ${i + 1}`, type: "bank", openingBalanceMinor: 0n, openingBalanceDate: new Date("2026-01-01") } }).then((a) => a.id),
  ),
);
const categories = await db.category.findMany({ where: { userId: DEV_USER_ID } });
const expenseCategories = categories.filter((c) => c.kind === "expense");

let failed = false;
try {
  for (let i = 0; i < workerCount; i++) startWorker(`worker ${i + 1}`);
  await sleep(2500); // let them boot, so the drill measures draining, not startup

  const start = performance.now();
  let next = 0;
  let killedAt: number | null = null;
  const record = async () => {
    for (let n = next++; n < total; n = next++) {
      const income = n % 10 === 0;
      const category = income || n % 3 === 0 ? null : expenseCategories[n % expenseCategories.length]!.id;
      await service.record(DEV_USER_ID, `drill-${n}`, {
        accountId: accountIds[n % accountIds.length]!,
        kind: income ? "income" : "expense",
        amountMinor: BigInt(100 + n),
        effectiveDate: `2026-${n % 2 ? "12" : "11"}-0${1 + (n % 8)}`,
        description: null,
        categoryId: category,
      });
      if (values.kill && killedAt === null && n === Math.floor(total / 3)) {
        killedAt = performance.now();
        const victim = workers[0]!;
        victim.child.kill("SIGKILL");
        console.log(`killed ${victim.label} with SIGKILL after ${n} transactions; restarting it in 3 s`);
        setTimeout(() => startWorker(`${victim.label} (restarted)`), 3000);
      }
    }
  };
  await Promise.all(Array.from({ length: 10 }, record));
  const recordedSeconds = (performance.now() - start) / 1000;

  for (;;) {
    const backlog = await outbox.backlog();
    if (backlog.pending + backlog.processing === 0) break;
    if (performance.now() - start > 180_000) throw new Error(`did not drain: ${JSON.stringify(backlog)}`);
    await sleep(100);
  }
  const drainedSeconds = (performance.now() - start) / 1000;
  const exitCodes = await stopAll();

  const differences = await findDifferences(db);
  const backlog = await outbox.backlog();
  const [counts] = await db.$queryRaw<{ delivered: bigint; retried: bigint; inbox: bigint }[]>`
    SELECT count(*) FILTER (WHERE status = 'delivered') AS delivered,
           count(*) FILTER (WHERE attempts > 1) AS retried,
           (SELECT count(*) FROM processed_events) AS inbox
    FROM outbox_events`;
  const idle = workers.filter((w) => w.events === 0 && w.child.signalCode === null).map((w) => w.label);

  console.table(workers.map((w) => ({ worker: w.label, "batches claimed": w.batches, "events claimed": w.events })));
  console.table([
    {
      workers: workerCount,
      accounts: accountCount,
      transactions: total,
      "recorded in s": recordedSeconds.toFixed(1),
      "fully drained in s": drainedSeconds.toFixed(1),
      "events/s": (total / drainedSeconds).toFixed(0),
      delivered: Number(counts!.delivered),
      quarantined: backlog.quarantined,
      "claimed twice": Number(counts!.retried),
      "inbox rows": Number(counts!.inbox),
      "rows differing from ledger": differences.length,
      "exit codes": exitCodes.join(","),
    },
  ]);

  const problems = [
    Number(counts!.delivered) !== total && `delivered ${counts!.delivered} of ${total}`,
    backlog.quarantined > 0 && `${backlog.quarantined} quarantined`,
    Number(counts!.inbox) !== total && `inbox has ${counts!.inbox} rows, expected ${total}`,
    differences.length > 0 && `${differences.length} rows differ from the ledger`,
    exitCodes.some((c) => c !== 0) && "a worker did not exit cleanly",
    idle.length > 0 && `idle workers: ${idle.join(", ")}`,
  ].filter(Boolean);
  if (problems.length > 0) {
    failed = true;
    console.error(`DRILL FAILED: ${problems.join("; ")}`);
  } else {
    console.log("DRILL PASSED");
  }
} finally {
  await stopAll();
  await db.$disconnect();
}
process.exitCode = failed ? 1 : 0;
