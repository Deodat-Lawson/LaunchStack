import circus from "jest-circus/runner";

/** @typedef {{end(options: {timeout: number}): Promise<void>}} PostgresPool */

/**
 * @param {unknown} globalConfig
 * @param {unknown} config
 * @param {{global: {trackTestPostgresPool?: (pool: PostgresPool) => void}}} environment
 * @param {...unknown} args
 */
export default async function runWithPostgresTeardown(globalConfig, config, environment, ...args) {
    /** @type {Set<PostgresPool>} */
    const pools = new Set();
    environment.global.trackTestPostgresPool = pool => pools.add(pool);
    try {
        return await circus.default(globalConfig, config, environment, ...args);
    } finally {
        // Suite afterAll hooks can use their fixtures until the runner returns.
        // postgres.end() also closes its connection lifetime and idle timers.
        await Promise.all(Array.from(pools, pool => pool.end({ timeout: 5 })));
        delete environment.global.trackTestPostgresPool;
    }
}
