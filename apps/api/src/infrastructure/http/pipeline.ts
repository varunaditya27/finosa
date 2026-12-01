import { randomUUID } from "node:crypto";
import type { RequestListener } from "node:http";
import type { Logger } from "pino";
import { HttpError } from "./http-error.ts";
import { sendProblem } from "./response.ts";
import type { RequestHandler } from "./router.ts";

// A client may send its own id so one action can be followed across systems; only plain characters are kept.
const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{1,64}$/;

export function withRequestHandling(handler: RequestHandler, logger: Logger): RequestListener {
  return async (req, res) => {
    const sent = req.headers["x-request-id"];
    const requestId = typeof sent === "string" && SAFE_REQUEST_ID.test(sent) ? sent : randomUUID();
    res.setHeader("x-request-id", requestId);
    const log = logger.child({ requestId });
    const started = performance.now();
    const { pathname } = new URL(req.url ?? "/", "http://localhost");

    res.on("finish", () => {
      log.info(
        { method: req.method, path: pathname, status: res.statusCode, ms: Math.round(performance.now() - started) },
        "request completed",
      );
    });

    try {
      await handler(req, res);
    } catch (err) {
      if (res.headersSent) {
        log.error({ err }, "error after the response had started");
        res.destroy();
        return;
      }
      if (err instanceof HttpError) {
        for (const [name, value] of Object.entries(err.headers)) res.setHeader(name, value);
        sendProblem(res, err.status, err.message, err.detail, err.extensions);
        return;
      }
      log.error({ err }, "unhandled error");
      sendProblem(res, 500, "Internal Server Error");
    }
  };
}
