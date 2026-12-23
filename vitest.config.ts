import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Without the rest between the queries on the store, which is meant for a
  // real triplestore
  test: { env: { SLEEP_BETWEEN_QUERIES: "0" } },
  resolve: {
    alias: {
      mu: fileURLToPath(new URL("./test/mu-stub.ts", import.meta.url)),
    },
  },
});
