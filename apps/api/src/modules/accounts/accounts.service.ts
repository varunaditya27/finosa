import { invalidField } from "../../infrastructure/http/request-body.ts";
import type { Account, AccountRepository, NewAccount } from "./accounts.repository.ts";

export function createAccountService(repository: AccountRepository) {
  return {
    create: (userId: string, input: NewAccount) => repository.create(userId, input),
    list: (userId: string) => repository.list(userId),
    get: (userId: string, id: string) => repository.find(userId, id),
    async withBalance(userId: string, account: Account) {
      return { ...account, balanceMinor: await repository.balanceOf(userId, account) };
    },
    async balance(userId: string, id: string, asOf?: string) {
      const account = await repository.find(userId, id);
      if (!account) return null;
      // Before the opening date the account had no money to count, and the formula would quietly return the opening balance.
      if (asOf && asOf < account.openingBalanceDate) {
        throw invalidField("asOf", `the account opened on ${account.openingBalanceDate}`);
      }
      return repository.balance(userId, id, asOf);
    },
  };
}

export type AccountService = ReturnType<typeof createAccountService>;
