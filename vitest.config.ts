import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
export default defineConfig({
  resolve: {
    // Match the native TypeScript config's first platform suffix in UI tests.
    alias: [
      {
        find: /^(?:\.\/|\.\.\/lib\/)widgets$/,
        replacement: fileURLToPath(
          new URL("./apps/native/src/lib/widgets.ios.tsx", import.meta.url),
        ),
      },
    ],
  },
  test: {
    include: ["tests/**/*.test.ts"],
    testTimeout: 20000,
    hookTimeout: 30000,
    fileParallelism: false,
  },
});
