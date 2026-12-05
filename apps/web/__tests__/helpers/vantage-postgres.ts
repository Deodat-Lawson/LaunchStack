/** The container launcher publishes PostgreSQL on an OS-assigned loopback port. */
export function assertDisposableAttemptFixture(value: string) {
    const url = new URL(value);
    const expectedPort = process.env.VANTAGE_TEST_PG_PORT ?? "55439";
    if (
        !/^[1-9]\d{0,4}$/.test(expectedPort) ||
        url.protocol !== "postgres:" ||
        url.hostname !== "127.0.0.1" ||
        url.port !== expectedPort ||
        url.pathname !== "/vantage_followup_concurrency" ||
        url.search !== "" ||
        url.hash !== ""
    )
        throw new Error("Expected the dedicated disposable Vantage attempt fixture");
}
