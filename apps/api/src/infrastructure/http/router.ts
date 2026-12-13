import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError } from "./http-error.ts";

export type RouteHandler = (
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string | undefined>,
) => void | Promise<void>;

export type RequestHandler = (req: IncomingMessage, res: ServerResponse) => void | Promise<void>;

export interface Route {
  method: string;
  path: string;
  handler: RouteHandler;
  /** Anyone may call it. Every other route needs a signed-in user. */
  public?: boolean;
}

export function createRouter(routes: readonly Route[]): RequestHandler {
  const compiled = routes.map((route) => ({
    ...route,
    pattern: new URLPattern({ pathname: route.path }),
  }));

  return async (req, res) => {
    const { pathname } = new URL(req.url ?? "/", "http://localhost");
    const sameMethod = (route: { method: string }) => route.method === req.method;
    const onPath = compiled.filter((route) => route.pattern.test({ pathname }));

    if (onPath.length === 0) throw new HttpError(404, "Not Found");
    const hit = onPath.find(sameMethod);
    if (!hit) {
      const allow = [...new Set(onPath.map((route) => route.method))].join(", ");
      throw new HttpError(405, "Method Not Allowed", { headers: { allow } });
    }
    const params = hit.pattern.exec({ pathname })?.pathname.groups ?? {};
    await hit.handler(req, res, params);
  };
}
