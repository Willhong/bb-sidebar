import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const appTests = ["src/ThreadInbox.*.test.tsx", "src/ProjectFavicon.test.tsx"];
const common = {
  silent: "passed-only" as const,
  testTimeout: 30_000,
  setupFiles: ["./src/test-setup.ts"],
};

export default defineConfig({
  resolve: {
    // Load the real SVG data through leaf exports instead of the full barrel.
    alias: [
      {
        find: /^@hugeicons\/core-free-icons$/,
        replacement: fileURLToPath(new URL("./src/test-icon-data.ts", import.meta.url)),
      },
    ],
  },
  test: {
    // 17 workers, the default on 18 cores, peaked at 10 GB; agents often run this beside other builds.
    // VITEST_MAX_WORKERS or --maxWorkers raises it.
    maxWorkers: Math.max(1, Math.min(6, availableParallelism() - 1)),
    projects: [
      {
        extends: true,
        test: {
          ...common,
          name: "app",
          environment: "jsdom",
          include: appTests,
          isolate: true,
          setupFiles: [...common.setupFiles, "./src/test-app-setup.ts"],
        },
      },
      {
        extends: true,
        test: {
          ...common,
          name: "isolated",
          include: ["**/*.test.{ts,tsx}"],
          exclude: ["node_modules/**", ...appTests],
        },
      },
    ],
  },
});
