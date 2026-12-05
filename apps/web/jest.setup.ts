import type postgres from "postgres";

// Skip env validation in tests so that importing ~/env doesn't throw when
// required vars like DATABASE_URL / CLERK_SECRET_KEY aren't set in the test
// environment. Individual tests can still override process.env values.
process.env.SKIP_ENV_VALIDATION = "true";

declare global {
    function trackTestPostgresPool(client: ReturnType<typeof postgres>): void;
}

// Delegate to the real driver and register each pool with this suite's runner.
// This includes lazy auth/engine pools and fresh modules after jest.resetModules().
jest.mock("postgres", () => {
    const driver = jest.requireActual<typeof postgres>("postgres");
    return new Proxy(driver, {
        apply(target, receiver, args) {
            const pool = Reflect.apply(target, receiver, args) as ReturnType<typeof postgres>;
            globalThis.trackTestPostgresPool(pool);
            return pool;
        },
    });
});
