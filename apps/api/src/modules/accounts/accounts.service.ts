import type { Account, AccountRepository, NewAccount } from "./accounts.repository.ts";

export function createAccountService(repository: AccountRepository) {
  return {
    create: (userId: string, input: NewAccount) => repository.create(userId, input),
    list: (userId: string) => repository.list(userId),
    get: (userId: string, id: string) => repository.find(userId, id),
    async withBalance(userId: string, account: Account) {
      return { ...account, balanceMinor: await repository.balanceOf(userId, account) };
    },
    balance: (userId: string, id: string) => repository.balance(userId, id),
  };
}

export type AccountService = ReturnType<typeof createAccountService>;
