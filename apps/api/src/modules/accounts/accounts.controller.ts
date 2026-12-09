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

const balanceQuerySchema = z.strictObject({ asOf: z.iso.date().optional() });

// strict: a currency sent by the client is an error, the server always sets INR.
const createAccountSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  type: z.enum(AccountType),
  openingBalanceMinor: balanceMinorSchema,
  openingBalanceDate: z.iso.date(),
});

const toJson = (account: Account & { balanceMinor: bigint }) => ({
  ...account,
  openingBalanceMinor: account.openingBalanceMinor.toString(),
  balanceMinor: account.balanceMinor.toString(),
  createdAt: account.createdAt.toISOString(),
});

export function createAccountController(service: AccountService) {
  const create: RouteHandler = async (req, res) => {
    const input = parseWith(createAccountSchema, await readJsonBody(req));
    const user = getCurrentUser(req);
    sendJson(res, 201, toJson(await service.withBalance(user, await service.create(user, input))));
  };

  const list: RouteHandler = async (req, res) => {
    const user = getCurrentUser(req);
    const accounts = await service.list(user);
    // shortcut: one balance query per account, fine for a person's few accounts; sum in one query if lists grow.
    sendJson(res, 200, (await Promise.all(accounts.map((a) => service.withBalance(user, a)))).map(toJson));
  };

  const get: RouteHandler = async (req, res, params) => {
    // a malformed id cannot match anything, and the database would reject it, so answer 404 here
    const id = z.uuid().safeParse(params.id);
    const account = id.success ? await service.get(getCurrentUser(req), id.data) : null;
    if (!account) throw new HttpError(404, "Not Found");
    sendJson(res, 200, toJson(await service.withBalance(getCurrentUser(req), account)));
  };

  const balance: RouteHandler = async (req, res, params) => {
    const id = z.uuid().safeParse(params.id);
    const { asOf } = parseWith(balanceQuerySchema, Object.fromEntries(new URL(req.url ?? "/", "http://localhost").searchParams));
    const result = id.success ? await service.balance(getCurrentUser(req), id.data, asOf) : null;
    if (!result) throw new HttpError(404, "Not Found");
    sendJson(res, 200, { ...result, balanceMinor: result.balanceMinor.toString() });
  };

  return { create, list, get, balance };
}
