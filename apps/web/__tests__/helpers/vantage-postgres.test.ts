import { assertDisposableAttemptFixture } from "./vantage-postgres";

const original = process.env.VANTAGE_TEST_PG_PORT;
const fixture = "postgres://postgres@127.0.0.1:61111/vantage_followup_concurrency";
beforeEach(() => {
    process.env.VANTAGE_TEST_PG_PORT = "61111";
});
afterAll(() => {
    if (original === undefined) delete process.env.VANTAGE_TEST_PG_PORT;
    else process.env.VANTAGE_TEST_PG_PORT = original;
});

it("accepts the published port for the exact disposable loopback database", () => {
    expect(() => assertDisposableAttemptFixture(fixture)).not.toThrow();
});

it.each([
    fixture.replace("61111", "55439"),
    fixture.replace("127.0.0.1", "db.example"),
    fixture.replace("vantage_followup_concurrency", "vantage_demo"),
    fixture.replace("postgres:", "http:"),
    fixture + "?host=db.example",
    fixture + "#options",
])("rejects a mismatched disposable target %s", target => {
    expect(() => assertDisposableAttemptFixture(target)).toThrow();
});
