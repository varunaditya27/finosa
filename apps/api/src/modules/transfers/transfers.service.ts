import { HttpError } from "../../infrastructure/http/http-error.ts";
import { invalidField } from "../../infrastructure/http/request-body.ts";
import type { AccountService } from "../accounts/accounts.service.ts";
import type { NewTransfer, Transfer, TransferRepository } from "./transfers.repository.ts";

const sameRequest = (stored: Transfer, input: NewTransfer) =>
  stored.fromAccountId === input.fromAccountId &&
  stored.toAccountId === input.toAccountId &&
  stored.amountMinor === input.amountMinor &&
  stored.effectiveDate === input.effectiveDate &&
  stored.description === input.description;

function replay(stored: Transfer, input: NewTransfer): Transfer {
  if (sameRequest(stored, input)) return stored;
  throw new HttpError(422, "Unprocessable Content", {
    detail: "This Idempotency-Key was already used with a different request.",
  });
}

export function createTransferService(deps: { transfers: TransferRepository; accounts: AccountService }) {
  const { transfers, accounts } = deps;

  async function check(userId: string, input: NewTransfer): Promise<void> {
    if (input.fromAccountId === input.toAccountId) throw invalidField("toAccountId", "must differ from the account the money leaves");
    // An account that is missing and one that belongs to someone else look identical on purpose.
    const from = await accounts.get(userId, input.fromAccountId);
    if (!from) throw invalidField("fromAccountId", "unknown account");
    const to = await accounts.get(userId, input.toAccountId);
    if (!to) throw invalidField("toAccountId", "unknown account");
    // A balance counts only from its opening date, so a date before either would count one leg and not the other.
    const latestOpening = from.openingBalanceDate > to.openingBalanceDate ? from.openingBalanceDate : to.openingBalanceDate;
    if (input.effectiveDate < latestOpening) {
      throw invalidField("effectiveDate", `both accounts are counted from ${latestOpening}. Pick that day or later.`);
    }
  }

  return {
    async record(userId: string, idempotencyKey: string, input: NewTransfer): Promise<Transfer> {
      const existing = await transfers.findByKey(userId, idempotencyKey);
      if (existing) return replay(existing, input);

      await check(userId, input);
      const created = await transfers.create(userId, idempotencyKey, input);
      if (created) return created;

      // A request with the same key won the race between our lookup and our insert.
      const winner = await transfers.findByKey(userId, idempotencyKey);
      if (!winner) throw new Error("idempotency key is taken but no transfer was found");
      return replay(winner, input);
    },
  };
}

export type TransferService = ReturnType<typeof createTransferService>;
