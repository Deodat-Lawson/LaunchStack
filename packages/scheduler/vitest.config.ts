import { defineConfig } from "vitest/config";

export default defineConfig({
    test: {
        // The integration suites share one Postgres and the scheduler tick
        // scans every due job in it: two files running in parallel workers
        // would claim each other's jobs. Run test FILES serially — tests in
        // a file already run in order.
        fileParallelism: false,
    },
});
