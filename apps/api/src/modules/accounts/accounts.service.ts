import type { AccountRepository, NewAccount } from "./accounts.repository.ts";

export function createAccountService(repository: AccountRepository) {
  return {
    create: (userId: string, input: NewAccount) => repository.create(userId, input),
    list: (userId: string) => repository.list(userId),
    get: (userId: string, id: string) => repository.find(userId, id),
    balance: (userId: string, id: string) => repository.balance(userId, id),
  };
}

export type AccountService = ReturnType<typeof createAccountService>;
