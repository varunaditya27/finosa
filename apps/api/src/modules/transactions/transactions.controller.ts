import { z } from "zod";
import { TransactionKind } from "../../infrastructure/database/generated/client.ts";
import { getCurrentUser } from "../../infrastructure/http/current-user.ts";
import { HttpError } from "../../infrastructure/http/http-error.ts";
import { parseWith, readIdempotencyKey, readJsonBody } from "../../infrastructure/http/request-body.ts";
import { sendJson } from "../../infrastructure/http/response.ts";
import type { RouteHandler } from "../../infrastructure/http/router.ts";
import { amountMinorSchema } from "../../shared/money.ts";
import { decodeCursor, encodeCursor, type Cursor } from "./transactions.cursor.ts";
import type { Transaction } from "./transactions.repository.ts";
import type { TransactionService } from "./transactions.service.ts";

// strict: a currency or status sent by the client is an error, the server decides those.
const recordSchema = z.strictObject({
  accountId: z.uuid(),
  kind: z.enum(TransactionKind),
  amountMinor: amountMinorSchema,
  effectiveDate: z.iso.date(),
  description: z.string().trim().min(1).max(200).optional(),
  categoryId: z.uuid().optional(),
});

const listQuerySchema = z
  .strictObject({
    accountId: z.uuid().optional(),
    categoryId: z.uuid().optional(),
    uncategorized: z.literal("true").transform(() => true).optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z
      .string()
      .transform(decodeCursor)
      .refine((cursor): cursor is Cursor => cursor !== null, "not a cursor from this API")
      .optional(),
  })
  .refine((query) => !(query.uncategorized && query.categoryId), "use either uncategorized or categoryId, not both");

// At least one field must be present. Description and category are not corrected this way.
const correctionSchema = z
  .strictObject({
    accountId: z.uuid().optional(),
    amountMinor: amountMinorSchema.optional(),
    effectiveDate: z.iso.date().optional(),
  })
  .refine((change) => Object.values(change).some((value) => value !== undefined), "give at least one field to correct");

const categorySchema = z.strictObject({ categoryId: z.uuid().nullable() });

const toJson = (tx: Transaction) => ({
  ...tx,
  amountMinor: tx.amountMinor.toString(),
  createdAt: tx.createdAt.toISOString(),
});

export function createTransactionController(service: TransactionService) {
  const record: RouteHandler = async (req, res) => {
    const key = readIdempotencyKey(req);
    const body = parseWith(recordSchema, await readJsonBody(req));

    const tx = await service.record(getCurrentUser(req), key, {
      ...body,
      description: body.description ?? null,
      categoryId: body.categoryId ?? null,
    });
    sendJson(res, 201, toJson(tx));
  };

  const correct: RouteHandler = async (req, res, params) => {
    const key = readIdempotencyKey(req);
    // a malformed id cannot match anything, so answer 404 like a missing one
    const id = z.uuid().safeParse(params.id);
    if (!id.success) throw new HttpError(404, "Not Found");
    const change = parseWith(correctionSchema, await readJsonBody(req));

    sendJson(res, 201, toJson(await service.correct(getCurrentUser(req), key, id.data, change)));
  };

  const setCategory: RouteHandler = async (req, res, params) => {
    const id = z.uuid().safeParse(params.id);
    if (!id.success) throw new HttpError(404, "Not Found");
    const { categoryId } = parseWith(categorySchema, await readJsonBody(req));

    sendJson(res, 200, toJson(await service.setCategory(getCurrentUser(req), id.data, categoryId)));
  };

  const list: RouteHandler = async (req, res) => {
    const query = parseWith(
      listQuerySchema,
      Object.fromEntries(new URL(req.url ?? "/", "http://localhost").searchParams),
    );
    const { cursor, ...filter } = query;

    const { items, hasMore, totals } = await service.list(getCurrentUser(req), { ...filter, after: cursor });
    const last = items.at(-1);
    sendJson(res, 200, {
      items: items.map(toJson),
      nextCursor: hasMore && last ? encodeCursor({ date: last.effectiveDate, id: last.id }) : null,
      totals: { count: totals.count, incomeMinor: totals.incomeMinor.toString(), expenseMinor: totals.expenseMinor.toString() },
    });
  };

  return { record, correct, setCategory, list };
}
