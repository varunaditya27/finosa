import type { Route } from "../../infrastructure/http/router.ts";
import { createAuthController } from "./auth.controller.ts";
import type { AuthService } from "./auth.service.ts";
import type { LoginLimiter } from "./login-limiter.ts";
import type { SessionService } from "./sessions.ts";

export function createAuthRoutes(
  auth: AuthService,
  sessions: SessionService,
  limiter: LoginLimiter,
  trustedProxyHops: number,
): Route[] {
  const controller = createAuthController(auth, sessions, limiter, trustedProxyHops);
  return [
    { method: "POST", path: "/auth/signup", public: true, handler: controller.signup },
    { method: "POST", path: "/auth/login", public: true, handler: controller.login },
    { method: "POST", path: "/auth/logout", handler: controller.logout },
    { method: "GET", path: "/auth/me", handler: controller.me },
  ];
}
