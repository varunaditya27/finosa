import { clearToken, onUnauthorized, saveToken } from "@/auth/session";
import { ApiError, apiFetch } from "./client";

jest.mock("expo-secure-store", () => ({ isAvailableAsync: async () => false }));

const original = globalThis.fetch;
const fetchMock = jest.fn();

beforeEach(() => {
  process.env.EXPO_PUBLIC_API_URL = "http://192.168.1.5:3111";
  fetchMock.mockReset();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = original;
});

const reply = (status: number, body: unknown, type = "application/json") =>
  Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": type } }));

describe("apiFetch", () => {
  it("calls the configured address with the path and returns the parsed JSON", async () => {
    fetchMock.mockReturnValue(reply(200, [{ id: "a" }]));

    await expect(apiFetch("/api/v1/accounts")).resolves.toEqual([{ id: "a" }]);
    expect(fetchMock.mock.calls[0][0]).toBe("http://192.168.1.5:3111/api/v1/accounts");
  });

  it("returns nothing for a reply with no content", async () => {
    fetchMock.mockReturnValue(reply(204, undefined));

    await expect(apiFetch("/api/v1/auth/logout", { method: "POST" })).resolves.toBeUndefined();
  });

  it("sends a JSON body with the extra headers", async () => {
    fetchMock.mockReturnValue(reply(201, { id: "t" }));

    await apiFetch("/api/v1/transactions", { method: "POST", body: { amountMinor: "100" }, headers: { "Idempotency-Key": "k1" } });

    const [, init] = fetchMock.mock.calls[0];
    expect(init.method).toBe("POST");
    expect(init.body).toBe('{"amountMinor":"100"}');
    expect(init.headers).toMatchObject({ "content-type": "application/json", "Idempotency-Key": "k1" });
  });

  it("turns a problem response into an ApiError with the detail and field errors", async () => {
    fetchMock.mockReturnValue(
      reply(
        422,
        { title: "Unprocessable Content", status: 422, detail: "The request failed validation.", errors: [{ path: "accountId", message: "unknown account" }] },
        "application/problem+json",
      ),
    );

    const error = await apiFetch("/api/v1/transactions", { method: "POST", body: {} }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 422,
      message: "The request failed validation.",
      fieldErrors: [{ path: "accountId", message: "unknown account" }],
    });
  });

  it("uses the title when the problem has no detail", async () => {
    fetchMock.mockReturnValue(reply(404, { title: "Not Found", status: 404 }, "application/problem+json"));

    await expect(apiFetch("/nope")).rejects.toMatchObject({ status: 404, message: "Not Found", fieldErrors: [] });
  });

  it("gives a generic message when an error response is not JSON", async () => {
    fetchMock.mockReturnValue(Promise.resolve(new Response("<html>Bad gateway</html>", { status: 502 })));

    await expect(apiFetch("/x")).rejects.toMatchObject({ status: 502, message: "The server returned an error (502)." });
  });

  it("reports status 0 when the server cannot be reached", async () => {
    fetchMock.mockRejectedValue(new TypeError("Network request failed"));

    const error = await apiFetch("/x").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 0, message: "Cannot reach the server. Check your connection and that it is running." });
  });

  it("gives every request a time limit", async () => {
    fetchMock.mockReturnValue(reply(200, []));

    await apiFetch("/x");

    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it("reports status 0 with a clear message when the server takes too long", async () => {
    fetchMock.mockRejectedValue(Object.assign(new Error("The operation timed out."), { name: "TimeoutError" }));

    await expect(apiFetch("/x")).rejects.toMatchObject({ status: 0, message: "The server took too long to answer. Try again." });
  });

  it("fails clearly when the server address is not configured", async () => {
    delete process.env.EXPO_PUBLIC_API_URL;

    await expect(apiFetch("/x")).rejects.toThrow("EXPO_PUBLIC_API_URL");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  describe("signed in", () => {
    const refused = jest.fn();
    beforeEach(async () => {
      await clearToken();
      refused.mockReset();
      onUnauthorized(refused);
    });
    afterAll(() => onUnauthorized(null));

    it("sends the session token as a bearer header, and nothing when signed out", async () => {
      fetchMock.mockImplementation(() => reply(200, []));
      await apiFetch("/api/v1/accounts");
      expect(fetchMock.mock.calls[0][1].headers.authorization).toBeUndefined();

      await saveToken("abc");
      await apiFetch("/api/v1/accounts", { headers: { "Idempotency-Key": "k1" } });
      expect(fetchMock.mock.calls[1][1].headers).toMatchObject({ authorization: "Bearer abc", "Idempotency-Key": "k1" });
    });

    it("tells the app to sign out when the server refuses a token it sent", async () => {
      await saveToken("abc");
      fetchMock.mockReturnValue(reply(401, { title: "Unauthorized", status: 401 }, "application/problem+json"));
      await expect(apiFetch("/api/v1/accounts")).rejects.toMatchObject({ status: 401 });
      expect(refused).toHaveBeenCalledTimes(1);
    });

    it("ignores a late 401 for a token that is no longer the current one", async () => {
      await saveToken("old");
      fetchMock.mockImplementation(async () => {
        // Meanwhile the person signed out and someone else signed in.
        await saveToken("new");
        return new Response(JSON.stringify({ title: "Unauthorized", status: 401 }), { status: 401, headers: { "content-type": "application/problem+json" } });
      });
      await expect(apiFetch("/api/v1/accounts")).rejects.toMatchObject({ status: 401 });
      expect(refused).not.toHaveBeenCalled();
    });

    it("does not sign out on a 401 when no token was sent, such as a wrong password", async () => {
      fetchMock.mockReturnValue(reply(401, { title: "Unauthorized", status: 401, detail: "Email or password is wrong." }, "application/problem+json"));
      await expect(apiFetch("/api/v1/auth/login", { method: "POST", body: {} })).rejects.toMatchObject({ message: "Email or password is wrong." });
      expect(refused).not.toHaveBeenCalled();
    });

    it("does not sign out on other errors", async () => {
      await saveToken("abc");
      fetchMock.mockReturnValue(reply(403, { title: "Forbidden", status: 403 }, "application/problem+json"));
      await expect(apiFetch("/x")).rejects.toMatchObject({ status: 403 });
      expect(refused).not.toHaveBeenCalled();
    });
  });
});
