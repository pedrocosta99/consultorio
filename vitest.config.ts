import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Os arquivos da API abrem um Postgres embutido (PGlite) no beforeAll.
    hookTimeout: 60_000,
    include: ["packages/*/src/**/*.test.ts", "apps/*/src/**/*.test.{ts,tsx}"],
  },
});
