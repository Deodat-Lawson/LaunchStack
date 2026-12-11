/** Connection config for the engine's Postgres pool — the `db` slice of the engine config. */
export interface DbConfig {
    /** Postgres connection string (DATABASE_URL shape). */
    url: string;
    /** Max concurrent connections per pool. Defaults to 10. */
    maxConnections?: number;
    /**
     * Postgres `statement_timeout` for every session of the pool, in ms; 0
     * turns it off. Defaults to 120 000. A transaction that sets its own
     * (`SET LOCAL`) keeps it.
     */
    statementTimeoutMs?: number;
    /**
     * Postgres `idle_in_transaction_session_timeout`, in ms; 0 turns it off.
     * Defaults to 60 000. A transaction left open while its holder waits on
     * something else is ended by the server, which gives its connection back
     * to the pool instead of keeping it until the process restarts.
     */
    idleInTransactionTimeoutMs?: number;
}
