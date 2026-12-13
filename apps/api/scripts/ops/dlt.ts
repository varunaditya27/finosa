// Lists one consumer's dead letters, or sends them back for another try after the cause is fixed.
// Run: npm run dlt -- list <consumer>     show the dead letters (changes nothing)
//      npm run dlt -- replay <consumer>   copy every dead letter into the consumer's first retry topic
// <consumer> is monthly-totals, category-suggestions or recurring-detection. It works on KAFKA_BROKERS.
// Replaying keeps the dead letters in place, and a repeat is harmless because a consumer skips an event it already handled.
import { parseArgs } from "node:util";
import { z } from "zod";
import { loadConfig } from "../../src/infrastructure/config/config.ts";
import { readDeadLetters, replayDeadLetters } from "../../src/infrastructure/messaging/kafka.dlt.ts";
import { createRelayProducer } from "../../src/infrastructure/messaging/kafka.relay.ts";
import { RECURRING_DETECTION_CONSUMER } from "../../src/modules/recurring/recurring.consumer.ts";
import { MONTHLY_TOTALS_CONSUMER } from "../../src/modules/summaries/monthly-totals.projector.ts";
import { CATEGORY_SUGGESTIONS_CONSUMER } from "../../src/modules/suggestions/suggestions.consumer.ts";

const { positionals } = parseArgs({ allowPositionals: true });
const [command, consumer] = z
  .tuple([z.enum(["list", "replay"]), z.enum([MONTHLY_TOTALS_CONSUMER, CATEGORY_SUGGESTIONS_CONSUMER, RECURRING_DETECTION_CONSUMER])])
  .parse(positionals);

const { KAFKA_BROKERS, KAFKA_TOPIC } = loadConfig({ DATABASE_URL: "unused", ...process.env });
if (!KAFKA_BROKERS) throw new Error("KAFKA_BROKERS is not set");

if (command === "list") {
  const letters = await readDeadLetters(KAFKA_BROKERS, consumer, KAFKA_TOPIC);
  if (letters.length === 0) console.log("no dead letters");
  else {
    console.table(
      letters.map((m) => ({
        "event id": m.headers.eventId,
        type: m.headers.eventType,
        error: m.headers.error,
        "first seen at": `${m.headers.originTopic}:${m.headers.originPartition}:${m.headers.originOffset}`,
        "dead-lettered at": new Date(Number(m.timestamp)).toISOString(),
      })),
    );
  }
} else {
  const producer = await createRelayProducer(KAFKA_BROKERS);
  try {
    console.log(`replayed ${await replayDeadLetters(KAFKA_BROKERS, consumer, producer, KAFKA_TOPIC)} dead letter(s)`);
  } finally {
    await producer.disconnect();
  }
}
