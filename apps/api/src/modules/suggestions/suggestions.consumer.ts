import { z } from "zod";
import type { Prisma, PrismaClient } from "../../infrastructure/database/generated/client.ts";
import { PermanentFailure, type OutboxHandler } from "../../infrastructure/messaging/outbox.worker.ts";
import { IMPORT_COMPLETED } from "../imports/imports.events.ts";
import { TRANSACTION_RECORDED } from "../transactions/transactions.events.ts";
import { suggestCategory } from "./suggestions.rules.ts";

export const CATEGORY_SUGGESTIONS_CONSUMER = "category-suggestions";

// Extra fields are allowed so a newer producer does not break this consumer (doc 05, versioning).
const transactionEvent = z.object({
  schemaVersion: z.literal(1),
  payload: z.object({ transactionId: z.uuid(), userId: z.uuid() }),
});
const importEvent = z.object({
  schemaVersion: z.literal(1),
  payload: z.object({ batchId: z.uuid(), userId: z.uuid() }),
});

/** A transaction a suggestion makes sense for: a posted income or expense with no category yet and no suggestion. */
const needsSuggestion = {
  status: "posted",
  kind: { in: ["income", "expense"] },
  categoryId: null,
  suggestion: null,
} satisfies Prisma.TransactionWhereInput;

/** Runs the work and records the event as handled in one database transaction. An event already handled does nothing. */
const handleOnce = (db: PrismaClient, eventId: string, work: (tx: Prisma.TransactionClient) => Promise<void>) =>
  db.$transaction(async (tx) => {
    const inbox = await tx.processedEvent.createMany({
      data: [{ consumerName: CATEGORY_SUGGESTIONS_CONSUMER, eventId }],
      skipDuplicates: true,
    });
    if (inbox.count === 0) return;
    await work(tx);
  });

/** Stores a pending suggestion for each row the rules recognise. It never touches the transaction or any total. */
async function suggestFor(tx: Prisma.TransactionClient, userId: string, where: Prisma.TransactionWhereInput): Promise<void> {
  const rows = await tx.transaction.findMany({
    where: { userId, ...needsSuggestion, ...where },
    select: { id: true, kind: true, merchant: true, description: true },
  });
  if (rows.length === 0) return;
  const categories = await tx.category.findMany({ where: { userId }, select: { id: true, kind: true, name: true } });
  const idByName = new Map(categories.map((c) => [`${c.kind}:${c.name}`, c.id]));

  const data = rows.flatMap((row) => {
    if (row.kind !== "income" && row.kind !== "expense") return [];
    const suggestion = suggestCategory({ kind: row.kind, merchant: row.merchant, description: row.description });
    const categoryId = suggestion && idByName.get(`${row.kind}:${suggestion.categoryName}`);
    if (!suggestion || !categoryId) return [];
    return [
      {
        userId,
        transactionId: row.id,
        categoryId,
        confidence: suggestion.confidence,
        reason: suggestion.reason,
        model: suggestion.model,
        modelVersion: suggestion.modelVersion,
      },
    ];
  });
  // The unique key on transaction_id makes a repeat or a race harmless.
  await tx.categorySuggestion.createMany({ data, skipDuplicates: true });
}

function createRecordedHandler(db: PrismaClient): OutboxHandler {
  return async (event) => {
    const parsed = transactionEvent.safeParse(event.payload);
    if (!parsed.success) throw new PermanentFailure("malformed event");
    const { transactionId, userId } = parsed.data.payload;

    await handleOnce(db, event.id, async (tx) => {
      if (!(await tx.transaction.findFirst({ where: { id: transactionId, userId }, select: { id: true } }))) {
        throw new PermanentFailure("unknown transaction");
      }
      await suggestFor(tx, userId, { id: transactionId });
    });
  };
}

function createImportHandler(db: PrismaClient): OutboxHandler {
  return async (event) => {
    const parsed = importEvent.safeParse(event.payload);
    if (!parsed.success) throw new PermanentFailure("malformed event");
    const { batchId, userId } = parsed.data.payload;

    await handleOnce(db, event.id, async (tx) => {
      if (!(await tx.importBatch.findFirst({ where: { id: batchId, userId }, select: { id: true } }))) {
        throw new PermanentFailure("unknown import batch");
      }
      await suggestFor(tx, userId, { importBatchId: batchId });
    });
  };
}

/** The event types this consumer listens to. Imports write one batch event, not one event per row. */
export function categorySuggestionHandlers(db: PrismaClient): Record<string, OutboxHandler> {
  return {
    [TRANSACTION_RECORDED]: createRecordedHandler(db),
    [IMPORT_COMPLETED]: createImportHandler(db),
  };
}
