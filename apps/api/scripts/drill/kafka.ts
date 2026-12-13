// Crash drill with real relay and consumer processes. Run: npm run drill:kafka -- --consumers 3 --transactions 6000 --kill consumer
// --kill consumer  hard-kills one consumer process mid-run and restarts it 3 s later.
// --kill relay     hard-kills the relay mid-run and restarts it 3 s later, so some events are published twice.
// Records transactions through the real service while the processes move them through Kafka, then checks that every consumer
// handled every event once, that monthly_totals matches the ledger, and that nothing was dead-lettered.
// It uses throwaway topics and groups, truncates the database, and only runs against finosa_test (TEST_DATABASE_URL).
// It needs KAFKA_BROKERS. Exits 1 if any check fails.
import { KafkaJS } from "@confluentinc/kafka-javascript";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createPrismaClient } from "../../src/infrastructure/database/client.ts";
import { DEV_USER_ID, seedDatabase } from "../../src/infrastructure/database/seed.ts";
import { consumerTopics } from "../../src/infrastructure/messaging/kafka.consumer.ts";
import { createOutboxRepository } from "../../src/infrastructure/messaging/outbox.repository.ts";
import { createAccountRepository } from "../../src/modules/accounts/accounts.repository.ts";
import { createAccountService } from "../../src/modules/accounts/accounts.service.ts";
import { findDifferences } from "../../src/modules/summaries/monthly-totals.reconcile.ts";
import { MONTHLY_TOTALS_CONSUMER } from "../../src/modules/summaries/monthly-totals.projector.ts";
import { CATEGORY_SUGGESTIONS_CONSUMER } from "../../src/modules/suggestions/suggestions.consumer.ts";
import { createTransactionRepository } from "../../src/modules/transactions/transactions.repository.ts";
import { createTransactionService } from "../../src/modules/transactions/transactions.service.ts";

const { values } = parseArgs({
  options: { consumers: { type: "string", default: "3" }, transactions: { type: "string", default: "6000" }, accounts: { type: "string", default: "24" }, kill: { type: "string", default: "none" } },
});
const consumerCount = Number(values.consumers);
const total = Number(values.transactions);
const accountCount = Number(values.accounts);
if (!["none", "consumer", "relay"].includes(values.kill!)) throw new Error("--kill must be none, consumer or relay");
const url = process.env.TEST_DATABASE_URL;
if (!url || new URL(url).pathname !== "/finosa_test") throw new Error("TEST_DATABASE_URL must point at the finosa_test database");
const brokers = process.env.KAFKA_BROKERS;
if (!brokers) throw new Error("KAFKA_BROKERS is not set");

const topic = `finosa.drill.${crypto.randomUUID().slice(0, 8)}`;
const names = [MONTHLY_TOTALS_CONSUMER, CATEGORY_SUGGESTIONS_CONSUMER];
const groups = names.map((n) => `${topic}.${n}`);
const kafkaTopics = [topic, ...names.flatMap((n) => [...consumerTopics(n, topic).retry, consumerTopics(n, topic).dlt])];

const db = createPrismaClient(url);
const outbox = createOutboxRepository(db);
const service = createTransactionService({
  transactions: createTransactionRepository(db),
  accounts: createAccountService(createAccountRepository(db)),
});
const admin = new KafkaJS.Kafka({ kafkaJS: { brokers: brokers.split(","), logLevel: KafkaJS.logLevel.NOTHING } }).admin();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// The ML service is left out so the drill needs only Kafka and the database.
const { ML_SERVICE_URL: _url, ML_SHARED_SECRET: _secret, ...inherited } = process.env;
const env = { ...inherited, DATABASE_URL: url, KAFKA_BROKERS: brokers, KAFKA_TOPIC: topic, LOG_LEVEL: "warn" };
interface Proc {
  child: ChildProcess;
  label: string;
}
const procs: Proc[] = [];
function start(label: string, entry: string): Proc {
  const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(new URL(`../../src/${entry}`, import.meta.url))], { env, stdio: ["ignore", "ignore", "inherit"] });
  const proc = { child, label };
  procs.push(proc);
  return proc;
}
async function stopAll(): Promise<(number | null)[]> {
  const running = procs.filter((p) => p.child.exitCode === null && p.child.signalCode === null);
  for (const p of running) p.child.kill("SIGTERM");
  return Promise.all(running.map(async (p) => (await once(p.child, "exit"))[0] as number | null));
}
const messages = async (t: string) => (await admin.fetchTopicOffsets(t)).reduce((sum, p) => sum + Number(p.high) - Number(p.low), 0);

await admin.connect();
await admin.createTopics({ topics: kafkaTopics.map((t) => ({ topic: t, numPartitions: t === topic ? 12 : 3 })) });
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
  const relay = start("relay", "relay.ts");
  const consumers = Array.from({ length: consumerCount }, (_, i) => start(`consumer ${i + 1}`, "consumers.ts"));

  // Wait until every consumer process has joined both groups and holds partitions, so the drill measures sharing, not startup.
  const joinedBy = Date.now() + 90_000;
  for (;;) {
    const described = await admin.describeGroups(groups).catch(() => ({ groups: [] }));
    const ready = described.groups.length === groups.length && described.groups.every((g) => g.members.length === consumerCount && g.members.every((m) => m.assignment.topicPartitions.length > 0));
    if (ready) break;
    if (Date.now() > joinedBy) throw new Error("the consumers did not all join their groups in 90 s");
    await sleep(500);
  }

  const start0 = performance.now();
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
      if (values.kill !== "none" && killedAt === null && n === Math.floor(total / 3)) {
        killedAt = performance.now();
        const victim = values.kill === "relay" ? relay : consumers[0]!;
        victim.child.kill("SIGKILL");
        console.log(`killed ${victim.label} with SIGKILL after ${n} transactions; restarting it in 3 s`);
        setTimeout(() => start(`${victim.label} (restarted)`, values.kill === "relay" ? "relay.ts" : "consumers.ts"), 3000);
      }
    }
  };
  await Promise.all(Array.from({ length: 10 }, record));
  const recordedSeconds = (performance.now() - start0) / 1000;

  const inboxCount = async (name: string) => db.processedEvent.count({ where: { consumerName: name } });
  for (;;) {
    const backlog = await outbox.backlog();
    const handled = await Promise.all(names.map(inboxCount));
    if (backlog.pending + backlog.processing === 0 && handled.every((h) => h >= total)) break;
    if (performance.now() - start0 > 240_000) throw new Error(`did not finish: ${JSON.stringify(backlog)}, handled ${handled}`);
    await sleep(200);
  }
  const doneSeconds = (performance.now() - start0) / 1000;
  const exitCodes = await stopAll();

  const differences = await findDifferences(db);
  const backlog = await outbox.backlog();
  const delivered = await db.outboxEvent.count({ where: { status: "delivered" } });
  const handled = await Promise.all(names.map(inboxCount));
  const published = await messages(topic);
  const retried = (await Promise.all(names.flatMap((n) => consumerTopics(n, topic).retry).map(messages))).reduce((a, b) => a + b, 0);
  const deadLetters = (await Promise.all(names.map((n) => messages(consumerTopics(n, topic).dlt)))).reduce((a, b) => a + b, 0);

  console.table([
    {
      consumers: consumerCount,
      accounts: accountCount,
      transactions: total,
      kill: values.kill,
      "recorded in s": recordedSeconds.toFixed(1),
      "all handled in s": doneSeconds.toFixed(1),
      "events/s": (total / doneSeconds).toFixed(0),
      delivered,
      "published to Kafka": published,
      "moved to retry topics": retried,
      "dead letters": deadLetters,
      "handled (totals, suggestions)": handled.join(", "),
      "rows differing from ledger": differences.length,
      "exit codes": exitCodes.join(","),
    },
  ]);

  const problems = [
    delivered !== total && `delivered ${delivered} of ${total}`,
    backlog.quarantined > 0 && `${backlog.quarantined} quarantined`,
    published < total && `only ${published} of ${total} reached Kafka`,
    handled.some((h) => h !== total) && `handled counts ${handled.join(", ")}, expected ${total} each`,
    deadLetters > 0 && `${deadLetters} dead letters`,
    differences.length > 0 && `${differences.length} rows differ from the ledger`,
    exitCodes.some((c) => c !== 0) && "a process did not exit cleanly",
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
  await admin.deleteGroups(groups).catch(() => {});
  await admin.deleteTopics({ topics: kafkaTopics }).catch(() => {});
  await admin.disconnect();
}
process.exitCode = failed ? 1 : 0;
