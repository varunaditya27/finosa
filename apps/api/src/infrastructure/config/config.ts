import { z } from "zod";

const fields = z.object({
  DATABASE_URL: z.string().min(1),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  // How many proxies sit between the internet and the API; 0 means callers connect directly. Set it wrong and the rate limit can be dodged or hit everyone at once.
  TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
  // Web pages allowed to call the API from a browser, as comma-separated origins such as https://app.example.com. Empty means none.
  ALLOWED_ORIGINS: z
    .string()
    .default("")
    .transform((list) => list.split(",").map((origin) => origin.trim()).filter(Boolean))
    .refine((origins) => origins.every((o) => URL.canParse(o) && new URL(o).origin === o), "each entry must be an origin: scheme, host and optional port, no path or trailing slash"),
  // Kafka servers as comma-separated host:port pairs. The relay, the consumers and `npm run dlt` need it.
  KAFKA_BROKERS: z.string().min(1).optional(),
  // The main Kafka topic. Only the crash drill changes it, so it never touches the development topics or consumer groups.
  KAFKA_TOPIC: z.string().min(1).default("finosa.events"),
  // The Python service that finds repeating payments. Left unset, the consumers process simply does not look for them.
  ML_SERVICE_URL: z.url().optional(),
  // The password the consumers process sends to the Python service, which must be started with the same value.
  ML_SHARED_SECRET: z.string().min(32).optional(),
});

const schema = fields.refine((config) => !config.ML_SERVICE_URL || config.ML_SHARED_SECRET, {
  message: "ML_SHARED_SECRET is required when ML_SERVICE_URL is set",
  path: ["ML_SHARED_SECRET"],
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  return schema.parse(env);
}
