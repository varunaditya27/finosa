// Compares the ledger with monthly_totals and shows the outbox backlog. Run: npm run reconcile
// With --rebuild it first clears and rebuilds monthly_totals from the ledger. It works on DATABASE_URL.
// Differences can be plain lag while events are still pending, so read the backlog line first.
import { parseArgs } from "node:util";
import { loadConfig } from "../../src/infrastructure/config/config.ts";
import { createPrismaClient } from "../../src/infrastructure/database/client.ts";
import { createOutboxRepository } from "../../src/infrastructure/messaging/outbox.repository.ts";
import { findDifferences, rebuildAll } from "../../src/modules/summaries/monthly-totals.reconcile.ts";

const { values } = parseArgs({ options: { rebuild: { type: "boolean", default: false } } });
const db = createPrismaClient(loadConfig(process.env).DATABASE_URL);

try {
  console.log("outbox backlog:", await createOutboxRepository(db).backlog());
  if (values.rebuild) {
    await rebuildAll(db);
    console.log("monthly_totals rebuilt from the ledger");
  }
  const differences = await findDifferences(db);
  if (differences.length === 0) {
    console.log("monthly_totals matches the ledger");
  } else {
    console.table(
      differences.map((d) => ({
        month: d.month,
        kind: d.kind,
        account: d.accountId,
        category: d.categoryId,
        expected: d.expected ? `${d.expected.totalMinor} (${d.expected.count})` : "none",
        stored: d.stored ? `${d.stored.totalMinor} (${d.stored.count})` : "none",
      })),
    );
    process.exitCode = 1;
  }
} finally {
  await db.$disconnect();
}
