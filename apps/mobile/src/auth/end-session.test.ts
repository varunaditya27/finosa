import { QueryClient } from "@tanstack/react-query";
import { endSession } from "./end-session";
import { getToken, saveToken } from "./session";

jest.mock("expo-secure-store", () => ({ isAvailableAsync: async () => false }));

it("forgets the token and every cached answer, so the next person cannot see the last person's data", async () => {
  const cache = new QueryClient();
  cache.setQueryData(["accounts"], [{ name: "Asha Savings" }]);
  await saveToken("abc");

  await endSession(cache);

  expect(getToken()).toBeNull();
  expect(cache.getQueryData(["accounts"])).toBeUndefined();
});
