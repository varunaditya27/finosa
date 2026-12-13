import { setCurrentUser } from "../../infrastructure/http/current-user.ts";
import type { Route } from "../../infrastructure/http/router.ts";
import { bearerToken, unauthorized } from "./bearer.ts";
import type { SessionService } from "./sessions.ts";

/** Makes every route that is not marked public check the session first, and remember who is signed in. */
export function requireSession(routes: Route[], sessions: SessionService): Route[] {
  return routes.map((route) => {
    if (route.public) return route;
    return {
      ...route,
      handler: async (req, res, params) => {
        const userId = await sessions.resolve(bearerToken(req));
        if (!userId) throw unauthorized("The session token is not valid.");
        setCurrentUser(req, userId);
        return route.handler(req, res, params);
      },
    };
  });
}
