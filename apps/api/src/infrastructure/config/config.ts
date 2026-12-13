import { z } from "zod";

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  // The Python service that finds repeating payments. Left unset, the worker simply does not look for them.
  // How many proxies sit between the internet and the API; 0 means callers connect directly. Set it wrong and the rate limit can be dodged or hit everyone at once.
  TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
  ML_SERVICE_URL: z.url().optional(),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  return schema.parse(env);
}
