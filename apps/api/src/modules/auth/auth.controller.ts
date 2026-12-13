import type { IncomingMessage } from "node:http";
import { z } from "zod";
import { getCurrentUser } from "../../infrastructure/http/current-user.ts";
import { HttpError } from "../../infrastructure/http/http-error.ts";
import { parseWith, readJsonBody } from "../../infrastructure/http/request-body.ts";
import { sendJson } from "../../infrastructure/http/response.ts";
import type { RouteHandler } from "../../infrastructure/http/router.ts";
import { clientAddress } from "../../infrastructure/http/client-address.ts";
import type { AuthService, SignedIn } from "./auth.service.ts";
import { bearerToken, unauthorized } from "./bearer.ts";
import type { LoginLimiter } from "./login-limiter.ts";
import type { SessionService } from "./sessions.ts";

const email = z.string().trim().toLowerCase().pipe(z.email().max(254));

// Argon2 cost grows with input size, so the length is capped.
const signupSchema = z.strictObject({ email, password: z.string().min(12).max(128) });
const loginSchema = z.strictObject({ email, password: z.string().min(1).max(128) });

const toJson = ({ token, expiresAt, user }: SignedIn) => ({ token, expiresAt: expiresAt.toISOString(), user });

export function createAuthController(
  auth: AuthService,
  sessions: SessionService,
  limiter: LoginLimiter,
  trustedProxyHops: number,
) {
  async function beginTry(req: IncomingMessage, email: string) {
    const attempt = await limiter.begin(email, clientAddress(req, trustedProxyHops));
    if (attempt.retryAfter > 0) {
      throw new HttpError(429, "Too Many Requests", {
        detail: "Too many tries. Wait before trying again.",
        headers: { "retry-after": String(attempt.retryAfter) },
      });
    }
    return attempt;
  }

  const signup: RouteHandler = async (req, res) => {
    const input = parseWith(signupSchema, await readJsonBody(req));
    // A sign-up is never forgiven, so every one counts toward the address limit.
    await beginTry(req, input.email);
    const result = await auth.signup(input.email, input.password);
    if (!result) {
      throw new HttpError(409, "Conflict", { detail: "That email is already registered." });
    }
    sendJson(res, 201, toJson(result));
  };

  const login: RouteHandler = async (req, res) => {
    const input = parseWith(loginSchema, await readJsonBody(req));
    const attempt = await beginTry(req, input.email);
    const result = await auth.login(input.email, input.password);
    if (!result) throw unauthorized("Email or password is wrong.");
    await attempt.forgive();
    sendJson(res, 200, toJson(result));
  };

  const me: RouteHandler = async (req, res) => {
    const user = await auth.profile(getCurrentUser(req));
    if (!user) throw unauthorized("The session token is not valid.");
    sendJson(res, 200, user);
  };

  const logout: RouteHandler = async (req, res) => {
    await sessions.revoke(bearerToken(req));
    res.writeHead(204).end();
  };

  return { signup, login, me, logout };
}
