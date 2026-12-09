import { z } from "zod";
import { getCurrentUser } from "../../infrastructure/http/current-user.ts";
import { parseWith, readIdempotencyKey, readJsonBody } from "../../infrastructure/http/request-body.ts";
import { sendJson } from "../../infrastructure/http/response.ts";
import type { RouteHandler } from "../../infrastructure/http/router.ts";
import type { ImportService, PreviewRow } from "./imports.service.ts";

// The file itself is limited to 1 MB in the service; the extra room is for the JSON escaping around it.
const MAX_BODY_BYTES = 2 * 1024 * 1024;

const previewSchema = z.strictObject({ accountId: z.uuid(), csv: z.string() });

const commitSchema = z.strictObject({
  accountId: z.uuid(),
  csv: z.string(),
  keepLines: z
    .array(z.int())
    .min(1)
    .refine((lines) => new Set(lines).size === lines.length, "each line may appear once"),
});

const rowToJson = (row: Extract<PreviewRow, { row: unknown }>["row"]) => ({ ...row, amountMinor: row.amountMinor.toString() });

const toJson = (row: PreviewRow) => ("row" in row ? { ...row, row: rowToJson(row.row) } : row);

export function createImportController(service: ImportService) {
  const preview: RouteHandler = async (req, res) => {
    const body = parseWith(previewSchema, await readJsonBody(req, MAX_BODY_BYTES));
    const result = await service.preview(getCurrentUser(req), body);
    sendJson(res, 200, {
      ...result,
      previouslyImported: result.previouslyImported && { importedAt: result.previouslyImported.importedAt.toISOString() },
      rows: result.rows.map(toJson),
    });
  };

  const commit: RouteHandler = async (req, res) => {
    const key = readIdempotencyKey(req);
    const body = parseWith(commitSchema, await readJsonBody(req, MAX_BODY_BYTES));
    const { keptLines, ...batch } = await service.commit(getCurrentUser(req), key, body);
    sendJson(res, 201, { ...batch, createdAt: batch.createdAt.toISOString() });
  };

  return { preview, commit };
}
