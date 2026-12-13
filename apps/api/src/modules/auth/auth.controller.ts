import type { IncomingMessage } from "node:http";
import { z } from "zod";
import { HttpError } from "../../infrastructure/http/http-error.ts";
import { parseWith, readJsonBody } from "../../infrastructure/http/request-body.ts";
import { sendJson } from "../../infrastructure/http/response.ts";
import type { RouteHandler } from "../../infrastructure/http/router.ts";
import { clientAddress } from "../../infrastructure/http/client-address.ts";
import type { AuthService, SignedIn } from "./auth.service.ts";
import type { LoginLimiter } from "./login-limiter.ts";
import type { SessionService } from "./sessions.ts";

const email = z.string().trim().toLowerCase().pipe(z.email().max(254));

// Argon2 cost grows with input size, so the length is capped.
const signupSchema = z.strictObject({ email, password: z.string().min(12).max(128) });
const loginSchema = z.strictObject({ email, password: z.string().min(1).max(128) });

const unauthorized = (detail: string) =>
  new HttpError(401, "Unauthorized", { detail, headers: { "www-authenticate": "Bearer" } });

function bearerToken(req: IncomingMessage): string {
  const match = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "");
  if (!match) throw unauthorized("Send the session token as 'Authorization: Bearer <token>'.");
  return match[1]!;
}

const toJson = ({ token, expiresAt, user }: SignedIn) => ({ token, expiresAt: expiresAt.toISOString(), user });

export function createAuthController(
  auth: AuthService,
  sessions: SessionService,
  limiter: LoginLimiter,
  trustedProxyHops: number,
) {
  async function refuseWhileBlocked(req: IncomingMessage, email: string): Promise<string> {
    const address = clientAddress(req, trustedProxyHops);
    const seconds = await limiter.retryAfter(email, address);
    if (seconds > 0) {
      throw new HttpError(429, "Too Many Requests", {
        detail: "Too many failed tries. Wait before trying again.",
        headers: { "retry-after": String(seconds) },
      });
    }
    return address;
  }

  const signup: RouteHandler = async (req, res) => {
    const input = parseWith(signupSchema, await readJsonBody(req));
    const address = await refuseWhileBlocked(req, input.email);
    const result = await auth.signup(input.email, input.password);
    if (!result) {
      await limiter.recordFailure(input.email, address);
      throw new HttpError(409, "Conflict", { detail: "That email is already registered." });
    }
    sendJson(res, 201, toJson(result));
  };

  const login: RouteHandler = async (req, res) => {
    const input = parseWith(loginSchema, await readJsonBody(req));
    const address = await refuseWhileBlocked(req, input.email);
    const result = await auth.login(input.email, input.password);
    if (!result) {
      await limiter.recordFailure(input.email, address);
      throw unauthorized("Email or password is wrong.");
    }
    sendJson(res, 200, toJson(result));
  };

  const me: RouteHandler = async (req, res) => {
    const userId = await sessions.resolve(bearerToken(req));
    const user = userId ? await auth.profile(userId) : null;
    if (!user) throw unauthorized("The session token is not valid.");
    sendJson(res, 200, user);
  };

  const logout: RouteHandler = async (req, res) => {
    await sessions.revoke(bearerToken(req));
    res.writeHead(204).end();
  };

  return { signup, login, me, logout };
}
