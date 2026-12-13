import * as SecureStore from "expo-secure-store";

// Letters, digits, "." "-" and "_" are the only characters a SecureStore key may contain.
const KEY = "finosa.session";

let token: string | null = null;
let refusedListener: (() => void) | null = null;

export const getToken = () => token;

// Protected storage exists on Android and iOS only. Elsewhere, such as the web build, the token lives in memory and a reload signs out.
const hasProtectedStorage = () => SecureStore.isAvailableAsync();

export async function loadToken(): Promise<string | null> {
  try {
    if (await hasProtectedStorage()) token = await SecureStore.getItemAsync(KEY);
  } catch {
    // An unreadable keychain counts as signed out: the token stays null, so the app opens on the sign-in screen and not on an error.
  }
  return token;
}

export async function saveToken(value: string): Promise<void> {
  token = value;
  try {
    if (await hasProtectedStorage()) await SecureStore.setItemAsync(KEY, value);
  } catch {
    // The person is signed in for this run; they will only have to sign in again after a restart.
  }
}

export async function clearToken(): Promise<void> {
  token = null;
  try {
    if (await hasProtectedStorage()) await SecureStore.deleteItemAsync(KEY);
  } catch {
    // Memory is already cleared, and a token left in storage is refused by the server once the session ends.
  }
}

/** One listener, set by the session provider: the API client calls it when the server refuses the token. */
export function onUnauthorized(listener: (() => void) | null): void {
  refusedListener = listener;
}

export function notifyUnauthorized(): void {
  refusedListener?.();
}
