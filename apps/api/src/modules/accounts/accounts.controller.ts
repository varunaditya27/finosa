import { z } from "zod";
import { AccountType } from "../../infrastructure/database/generated/client.ts";
import { getCurrentUser } from "../../infrastructure/http/current-user.ts";
import { HttpError } from "../../infrastructure/http/http-error.ts";
import { parseWith, readJsonBody } from "../../infrastructure/http/request-body.ts";
import { sendJson } from "../../infrastructure/http/response.ts";
import type { RouteHandler } from "../../infrastructure/http/router.ts";
import { balanceMinorSchema } from "../../shared/money.ts";
import type { Account } from "./accounts.repository.ts";
import type { AccountService } from "./accounts.service.ts";

// strict: a currency sent by the client is an error, the server always sets INR.
const createAccountSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  type: z.enum(AccountType),
  openingBalanceMinor: balanceMinorSchema,
  openingBalanceDate: z.iso.date(),
});

const toJson = (account: Account) => ({
  ...account,
  openingBalanceMinor: account.openingBalanceMinor.toString(),
  createdAt: account.createdAt.toISOString(),
});

export function createAccountController(service: AccountService) {
  const create: RouteHandler = async (req, res) => {
    const input = parseWith(createAccountSchema, await readJsonBody(req));
    sendJson(res, 201, toJson(await service.create(getCurrentUser(req), input)));
  };

  const list: RouteHandler = async (req, res) => {
    const accounts = await service.list(getCurrentUser(req));
    sendJson(res, 200, accounts.map(toJson));
  };

  const get: RouteHandler = async (req, res, params) => {
    // a malformed id cannot match anything, and the database would reject it, so answer 404 here
    const id = z.uuid().safeParse(params.id);
    const account = id.success ? await service.get(getCurrentUser(req), id.data) : null;
    if (!account) throw new HttpError(404, "Not Found");
    sendJson(res, 200, toJson(account));
  };

  const balance: RouteHandler = async (req, res, params) => {
    const id = z.uuid().safeParse(params.id);
    const result = id.success ? await service.balance(getCurrentUser(req), id.data) : null;
    if (!result) throw new HttpError(404, "Not Found");
    sendJson(res, 200, { ...result, balanceMinor: result.balanceMinor.toString() });
  };

  return { create, list, get, balance };
}
