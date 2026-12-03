import { z } from "zod";
import { TransactionKind } from "../../infrastructure/database/generated/client.ts";
import { getCurrentUser } from "../../infrastructure/http/current-user.ts";
import { invalidField, parseWith, readJsonBody } from "../../infrastructure/http/request-body.ts";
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

const listQuerySchema = z.strictObject({
  accountId: z.uuid().optional(),
  categoryId: z.uuid().optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z
    .string()
    .transform(decodeCursor)
    .refine((cursor): cursor is Cursor => cursor !== null, "not a cursor from this API")
    .optional(),
});

const idempotencyKeySchema = z.string().min(1).max(255);

const toJson = (tx: Transaction) => ({
  ...tx,
  amountMinor: tx.amountMinor.toString(),
  createdAt: tx.createdAt.toISOString(),
});

export function createTransactionController(service: TransactionService) {
  const record: RouteHandler = async (req, res) => {
    const key = idempotencyKeySchema.safeParse(req.headers["idempotency-key"]);
    if (!key.success) throw invalidField("Idempotency-Key", "required, 1 to 255 characters");
    const body = parseWith(recordSchema, await readJsonBody(req));

    const tx = await service.record(getCurrentUser(req), key.data, {
      ...body,
      description: body.description ?? null,
      categoryId: body.categoryId ?? null,
    });
    sendJson(res, 201, toJson(tx));
  };

  const list: RouteHandler = async (req, res) => {
    const query = parseWith(
      listQuerySchema,
      Object.fromEntries(new URL(req.url ?? "/", "http://localhost").searchParams),
    );
    const { cursor, ...filter } = query;

    const { items, hasMore } = await service.list(getCurrentUser(req), { ...filter, after: cursor });
    const last = items.at(-1);
    sendJson(res, 200, {
      items: items.map(toJson),
      nextCursor: hasMore && last ? encodeCursor({ date: last.effectiveDate, id: last.id }) : null,
    });
  };

  return { record, list };
}
