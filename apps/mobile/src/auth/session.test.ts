import * as SecureStore from "expo-secure-store";
import { clearToken, getToken, loadToken, notifyUnauthorized, onUnauthorized, saveToken } from "./session";

jest.mock("expo-secure-store");
const store = jest.mocked(SecureStore);

let saved: Map<string, string>;

beforeEach(async () => {
  saved = new Map();
  store.isAvailableAsync.mockResolvedValue(true);
  store.getItemAsync.mockImplementation(async (key) => saved.get(key) ?? null);
  store.setItemAsync.mockImplementation(async (key, value) => void saved.set(key, value));
  store.deleteItemAsync.mockImplementation(async (key) => void saved.delete(key));
  await clearToken();
  jest.clearAllMocks();
  onUnauthorized(null);
});

describe("the stored token", () => {
  it("is kept in memory and in protected storage once saved", async () => {
    await saveToken("abc");
    expect(getToken()).toBe("abc");
    expect([...saved.values()]).toEqual(["abc"]);
  });

  it("is read back from protected storage after the app restarts", async () => {
    saved.set("finosa.session", "from-last-time");
    expect(await loadToken()).toBe("from-last-time");
    expect(getToken()).toBe("from-last-time");
  });

  it("is null when nothing was saved", async () => {
    expect(await loadToken()).toBeNull();
    expect(getToken()).toBeNull();
  });

  it("is removed from memory and storage by clearToken", async () => {
    await saveToken("abc");
    await clearToken();
    expect(getToken()).toBeNull();
    expect(saved.size).toBe(0);
  });

  it("stays in memory only where there is no protected storage, such as the web build", async () => {
    store.isAvailableAsync.mockResolvedValue(false);
    await saveToken("abc");
    expect(getToken()).toBe("abc");
    expect(store.setItemAsync).not.toHaveBeenCalled();
    expect(await loadToken()).toBe("abc");
    expect(store.getItemAsync).not.toHaveBeenCalled();
  });

  it("still counts as signed in for this run when protected storage refuses the write", async () => {
    store.setItemAsync.mockRejectedValue(new Error("keychain locked"));
    await expect(saveToken("abc")).resolves.toBeUndefined();
    expect(getToken()).toBe("abc");
  });

  it("is still cleared from memory when protected storage refuses the delete", async () => {
    await saveToken("abc");
    store.deleteItemAsync.mockRejectedValue(new Error("keychain locked"));
    await expect(clearToken()).resolves.toBeUndefined();
    expect(getToken()).toBeNull();
  });

  it("counts as signed out, instead of crashing the launch, when the keychain cannot be read", async () => {
    store.getItemAsync.mockRejectedValue(new Error("keychain unavailable"));
    expect(await loadToken()).toBeNull();
    expect(getToken()).toBeNull();
  });
});

describe("a refused token", () => {
  it("is reported to the one registered listener", () => {
    const listener = jest.fn();
    onUnauthorized(listener);
    notifyUnauthorized();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("is harmless when nobody is listening", () => {
    expect(() => notifyUnauthorized()).not.toThrow();
  });
});
