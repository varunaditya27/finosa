// Run after a migration that changes clean_payee: npm run backfill:payee-key -- [--batch 5000]
import { createPrismaClient } from "../src/infrastructure/database/client.ts";
import { backfillPayeeKey } from "../src/modules/recurring/backfill-payee-key.ts";

const i = process.argv.indexOf("--batch");
const batchSize = i === -1 ? 5000 : Number(process.argv[i + 1]);
const db = createPrismaClient(process.env.DATABASE_URL!);
let batches = 0;
const started = Date.now();
const changed = await backfillPayeeKey(db, {
  batchSize,
  onBatch: () => { if (++batches % 100 === 0) console.log(`${batches} batches, ${Math.round((Date.now() - started) / 1000)} s`); },
});
console.log(`changed ${changed} rows in ${batches} batches, ${Math.round((Date.now() - started) / 1000)} s`);
await db.$disconnect();
