// Lists quarantined outbox events, or puts them back in the queue after the cause is fixed.
// Run: npm run requeue                  list quarantined events (changes nothing)
//      npm run requeue -- --all         put every quarantined event back
//      npm run requeue -- --id <uuid>   put chosen events back (repeat --id for several)
// It works on DATABASE_URL. Only quarantined events are touched.
import { parseArgs } from "node:util";
import { z } from "zod";
import { loadConfig } from "../../src/infrastructure/config/config.ts";
import { createPrismaClient } from "../../src/infrastructure/database/client.ts";
import { createOutboxRepository } from "../../src/infrastructure/messaging/outbox.repository.ts";

const { values } = parseArgs({ options: { all: { type: "boolean", default: false }, id: { type: "string", multiple: true } } });
const ids = z.array(z.uuid()).parse(values.id ?? []);
if (values.all && ids.length > 0) throw new Error("Use either --all or --id, not both");

const db = createPrismaClient(loadConfig(process.env).DATABASE_URL);
const outbox = createOutboxRepository(db);

try {
  if (!values.all && ids.length === 0) {
    const quarantined = await outbox.listQuarantined();
    if (quarantined.length === 0) console.log("no quarantined events");
    else console.table(quarantined.map((e) => ({ id: e.id, type: e.eventType, attempts: e.attempts, "last error": e.lastErrorCode, "occurred at": e.occurredAt.toISOString() })));
  } else {
    console.log(`requeued ${await outbox.requeue(values.all ? undefined : ids)} event(s)`);
  }
} finally {
  await db.$disconnect();
}
