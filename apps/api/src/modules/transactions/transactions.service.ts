import { HttpError } from "../../infrastructure/http/http-error.ts";
import { invalidField } from "../../infrastructure/http/request-body.ts";
import type { EventBus } from "../../infrastructure/events/event-bus.ts";
import type { AccountService } from "../accounts/accounts.service.ts";
import { transactionRecorded, TRANSACTION_RECORDED } from "./transactions.events.ts";
import type { ListFilter, NewTransaction, Totals, Transaction, TransactionRepository } from "./transactions.repository.ts";

export interface Correction {
  accountId?: string;
  amountMinor?: bigint;
  effectiveDate?: string;
}

const sameFields = (stored: Transaction, input: NewTransaction) =>
  stored.accountId === input.accountId &&
  stored.kind === input.kind &&
  stored.amountMinor === input.amountMinor &&
  stored.effectiveDate === input.effectiveDate &&
  stored.description === input.description &&
  stored.categoryId === input.categoryId;

const sameRequest = (stored: Transaction, input: NewTransaction) => stored.replacesId === null && sameFields(stored, input);

const keyReused = () =>
  new HttpError(422, "Unprocessable Content", {
    detail: "This Idempotency-Key was already used with a different request.",
  });

function replay(stored: Transaction, input: NewTransaction): Transaction {
  if (sameRequest(stored, input)) return stored;
  throw keyReused();
}

function replayCorrection(stored: Transaction, originalId: string, change: Correction): Transaction {
  const matches =
    stored.replacesId === originalId &&
    (change.accountId === undefined || change.accountId === stored.accountId) &&
    (change.amountMinor === undefined || change.amountMinor === stored.amountMinor) &&
    (change.effectiveDate === undefined || change.effectiveDate === stored.effectiveDate);
  if (matches) return stored;
  throw keyReused();
}

export function createTransactionService(deps: {
  transactions: TransactionRepository;
  accounts: AccountService;
  events: EventBus;
}) {
  const { transactions, accounts, events } = deps;

  async function checkCategory(userId: string, categoryId: string, kind: NewTransaction["kind"]): Promise<void> {
    const category = await transactions.findCategory(userId, categoryId);
    if (!category) throw invalidField("categoryId", "unknown category");
    if (category.kind !== kind) throw invalidField("categoryId", `not an ${kind} category`);
  }

  // An account that is missing and one that belongs to someone else look identical on purpose.
  async function checkReferences(userId: string, input: NewTransaction): Promise<void> {
    if (!(await accounts.get(userId, input.accountId))) throw invalidField("accountId", "unknown account");
    if (input.categoryId) await checkCategory(userId, input.categoryId, input.kind);
  }

  return {
    async record(userId: string, idempotencyKey: string, input: NewTransaction): Promise<Transaction> {
      const existing = await transactions.findByKey(userId, idempotencyKey);
      if (existing) return replay(existing, input);

      await checkReferences(userId, input);
      const created = await transactions.create(userId, idempotencyKey, input);
      if (created) {
        events.publish(TRANSACTION_RECORDED, transactionRecorded(userId, created));
        return created;
      }

      // A request with the same key won the race between our lookup and our insert.
      const winner = await transactions.findByKey(userId, idempotencyKey);
      if (!winner) throw new Error("idempotency key is taken but no transaction was found");
      return replay(winner, input);
    },

    async correct(userId: string, idempotencyKey: string, id: string, change: Correction): Promise<Transaction> {
      const done = await transactions.findByKey(userId, idempotencyKey);
      if (done) return replayCorrection(done, id, change);

      const original = await transactions.find(userId, id);
      if (!original) throw new HttpError(404, "Not Found");
      if (original.kind === "transfer_in" || original.kind === "transfer_out") {
        throw new HttpError(409, "Conflict", { detail: "A transfer cannot be corrected yet." });
      }

      if (original.status === "posted") {
        const input: NewTransaction = {
          accountId: change.accountId ?? original.accountId,
          kind: original.kind,
          amountMinor: change.amountMinor ?? original.amountMinor,
          effectiveDate: change.effectiveDate ?? original.effectiveDate,
          description: original.description,
          categoryId: original.categoryId,
        };
        if (sameFields(original, input)) throw invalidField("body", "the correction changes nothing");
        if (input.accountId !== original.accountId && !(await accounts.get(userId, input.accountId))) {
          throw invalidField("accountId", "unknown account");
        }
        const result = await transactions.replace(userId, idempotencyKey, id, input);
        if (typeof result !== "string") return result;
      }

      // The original was already voided, or a request with the same key just won the race.
      const winner = await transactions.findByKey(userId, idempotencyKey);
      if (winner) return replayCorrection(winner, id, change);
      throw new HttpError(409, "Conflict", {
        detail: "This transaction was already voided. Correct its replacement instead.",
      });
    },

    async setCategory(userId: string, id: string, categoryId: string | null): Promise<Transaction> {
      const original = await transactions.find(userId, id);
      if (!original) throw new HttpError(404, "Not Found");
      if (original.kind === "transfer_in" || original.kind === "transfer_out") {
        throw new HttpError(409, "Conflict", { detail: "A transfer has no category." });
      }
      if (categoryId) await checkCategory(userId, categoryId, original.kind);

      const updated = original.status === "posted" ? await transactions.updateCategory(userId, id, categoryId) : null;
      if (updated) return updated;
      throw new HttpError(409, "Conflict", {
        detail: "This transaction was voided. Change the category of its replacement instead.",
      });
    },

    async list(userId: string, filter: ListFilter): Promise<{ items: Transaction[]; hasMore: boolean; totals: Totals }> {
      const [rows, totals] = await Promise.all([
        transactions.list(userId, { ...filter, limit: filter.limit + 1 }),
        transactions.totals(userId, filter),
      ]);
      return { items: rows.slice(0, filter.limit), hasMore: rows.length > filter.limit, totals };
    },
  };
}

export type TransactionService = ReturnType<typeof createTransactionService>;
