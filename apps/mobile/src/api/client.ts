import { getToken, notifyUnauthorized } from "@/auth/session";

export type FieldError = { path: string; message: string };

/** Status 0 means the server could not be reached at all. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly fieldErrors: FieldError[] = [],
  ) {
    super(message);
    this.name = "ApiError";
  }
}

// shortcut: one limit for every request; a slow upload or a big list may need its own limit later.
const TIMEOUT_MS = 10_000;

type Options = { method?: string; body?: unknown; headers?: Record<string, string> };

export async function apiFetch<T = unknown>(path: string, { method = "GET", body, headers }: Options = {}): Promise<T> {
  // Expo copies this value into the app when it is bundled, so it needs exactly this spelling and a restart to change.
  const base = process.env.EXPO_PUBLIC_API_URL;
  if (!base) throw new Error("EXPO_PUBLIC_API_URL is not set. Copy .env.example to .env and restart the dev server.");

  const token = getToken();
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new ApiError(0, "The server took too long to answer. Try again.");
    }
    throw new ApiError(0, "Cannot reach the server. Check your connection and that it is running.");
  }
  if (!response.ok) {
    // A 401 with no token sent is just a wrong password; only a refused token means the session is over. A late answer for
    // a token that has since been replaced, by someone else signing in, must not sign the new person out.
    if (response.status === 401 && token && token === getToken()) notifyUnauthorized();
    throw await toApiError(response);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

async function toApiError(response: Response): Promise<ApiError> {
  const problem = (await response.json().catch(() => null)) as { title?: string; detail?: string; errors?: FieldError[] } | null;
  const message = problem?.detail ?? problem?.title ?? `The server returned an error (${response.status}).`;
  return new ApiError(response.status, message, problem?.errors ?? []);
}
