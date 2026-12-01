import type { ServerResponse } from "node:http";

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

export function sendProblem(
  res: ServerResponse,
  status: number,
  title: string,
  detail?: string,
  extensions: Record<string, unknown> = {},
): void {
  res.writeHead(status, { "content-type": "application/problem+json" });
  res.end(
    JSON.stringify({ type: "about:blank", title, status, detail, ...extensions, requestId: res.getHeader("x-request-id") }),
  );
}
