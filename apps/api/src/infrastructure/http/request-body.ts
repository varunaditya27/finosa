import type { IncomingMessage } from "node:http";
import { z } from "zod";
import { HttpError } from "./http-error.ts";

export const DEFAULT_MAX_BODY_BYTES = 100 * 1024;

const tooLarge = () => new HttpError(413, "Content Too Large", { headers: { connection: "close" } });

export function readJsonBody(req: IncomingMessage, maxBytes = DEFAULT_MAX_BODY_BYTES): Promise<unknown> {
  const mediaType = req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
  if (mediaType !== "application/json") {
    return Promise.reject(new HttpError(415, "Unsupported Media Type", { detail: "Send the body as application/json." }));
  }
  if (Number(req.headers["content-length"]) > maxBytes) return Promise.reject(tooLarge());

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        req.removeAllListeners("data");
        reject(tooLarge());
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new HttpError(400, "Bad Request", { detail: "The body is not valid JSON." }));
      }
    });
    req.on("error", reject);
  });
}

export function parseWith<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  const result = schema.safeParse(data);
  if (result.success) return result.data;
  throw new HttpError(422, "Unprocessable Content", {
    detail: "The request failed validation.",
    extensions: { errors: result.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })) },
  });
}

export function invalidField(path: string, message: string): HttpError {
  return new HttpError(422, "Unprocessable Content", {
    detail: "The request failed validation.",
    extensions: { errors: [{ path, message }] },
  });
}

const idempotencyKeySchema = z.string().min(1).max(255);

export function readIdempotencyKey(req: IncomingMessage): string {
  const key = idempotencyKeySchema.safeParse(req.headers["idempotency-key"]);
  if (!key.success) throw invalidField("Idempotency-Key", "required, 1 to 255 characters");
  return key.data;
}
