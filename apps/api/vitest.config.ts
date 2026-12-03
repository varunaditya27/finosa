import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

export default defineConfig(({ mode }) => ({
  // Database test files share one database and truncate it, so they cannot run side by side.
  test: { env: loadEnv(mode, process.cwd(), ""), fileParallelism: false },
}));
