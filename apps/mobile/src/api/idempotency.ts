/**
 * The server treats one key as one save. A retry of the same body must reuse the key, so a lost reply cannot
 * post twice; a changed body must get a new key, or the server rejects it as a different request.
 */
export function createKeyKeeper(newKey: () => string) {
  let last: { body: string; key: string } | null = null;
  return {
    keyFor(body: unknown): string {
      const json = JSON.stringify(body);
      if (last?.body !== json) last = { body: json, key: newKey() };
      return last.key;
    },
  };
}
