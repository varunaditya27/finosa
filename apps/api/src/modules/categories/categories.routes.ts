import { getCurrentUser } from "../../infrastructure/http/current-user.ts";
import { sendJson } from "../../infrastructure/http/response.ts";
import type { Route } from "../../infrastructure/http/router.ts";
import type { CategoryRepository } from "./categories.repository.ts";

export function createCategoryRoutes(repository: CategoryRepository): Route[] {
  return [
    {
      method: "GET",
      path: "/categories",
      handler: async (req, res) => sendJson(res, 200, await repository.list(getCurrentUser(req))),
    },
  ];
}
