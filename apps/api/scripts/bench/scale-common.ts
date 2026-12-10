// Shared by the scale benchmark scripts. Everything here is guarded so it can only ever reach the throwaway scale database.
import pg from "pg";

const SCALE_PORT = "5461";
const SCALE_DB = "finosa_scale";

/** The scale database URL: SCALE_DATABASE_URL if set, else DATABASE_URL pointed at the scale container. */
export function scaleUrl(): string {
  const explicit = process.env.SCALE_DATABASE_URL;
  const url = new URL(explicit ?? process.env.DATABASE_URL ?? "");
  if (!explicit) {
    url.port = SCALE_PORT;
    url.pathname = `/${SCALE_DB}`;
  }
  if (url.pathname !== `/${SCALE_DB}`) throw new Error(`the scale benchmark only runs against the ${SCALE_DB} database`);
  return url.toString();
}

export const createPool = (max: number) => new pg.Pool({ connectionString: scaleUrl(), max });

export const percentile = (values: number[], p: number) =>
  [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))]!;
export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
