import type { IncomingMessage } from "node:http";
import { HttpError } from "../../infrastructure/http/http-error.ts";

export const unauthorized = (detail: string) =>
  new HttpError(401, "Unauthorized", { detail, headers: { "www-authenticate": "Bearer" } });

export function bearerToken(req: IncomingMessage): string {
  const match = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? "");
  if (!match) throw unauthorized("Send the session token as 'Authorization: Bearer <token>'.");
  return match[1]!;
}
