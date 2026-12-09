import { z } from "zod";
import { getCurrentUser } from "../../infrastructure/http/current-user.ts";
import { parseWith, readIdempotencyKey, readJsonBody } from "../../infrastructure/http/request-body.ts";
import { sendJson } from "../../infrastructure/http/response.ts";
import type { RouteHandler } from "../../infrastructure/http/router.ts";
import { amountMinorSchema } from "../../shared/money.ts";
import type { TransferService } from "./transfers.service.ts";

// strict: a kind, status or currency sent by the client is an error, the server decides those.
const recordSchema = z.strictObject({
  fromAccountId: z.uuid(),
  toAccountId: z.uuid(),
  amountMinor: amountMinorSchema,
  effectiveDate: z.iso.date(),
  description: z.string().trim().min(1).max(200).optional(),
});

export function createTransferController(service: TransferService) {
  const record: RouteHandler = async (req, res) => {
    const key = readIdempotencyKey(req);
    const body = parseWith(recordSchema, await readJsonBody(req));

    const transfer = await service.record(getCurrentUser(req), key, { ...body, description: body.description ?? null });
    sendJson(res, 201, { ...transfer, amountMinor: transfer.amountMinor.toString(), createdAt: transfer.createdAt.toISOString() });
  };

  return { record };
}
