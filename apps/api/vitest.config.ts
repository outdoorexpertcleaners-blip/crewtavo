import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Businesses in tests are live unless a test says otherwise (test/setup/liveSending.ts).
    setupFiles: ["./test/setup/liveSending.ts"],
  },
});
