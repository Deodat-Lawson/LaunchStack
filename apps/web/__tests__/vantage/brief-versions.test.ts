import { briefVersions } from "~/app/employer/tools/vantage/_lib/briefVersions";

const run = (id: string, created_at: string, status = "accepted") => ({ id, created_at, status });

test("a week's briefs are numbered in the order they were written, accepted ones only", () => {
    const { numbers, newest, written } = briefVersions([
        run("c", "2026-12-09T09:00:00Z"),
        run("a", "2026-12-07T09:00:00Z"),
        run("x", "2026-12-08T09:00:00Z", "failed"),
        run("b", "2026-12-08T09:00:00Z"),
    ]);
    expect(written.map(r => r.id)).toEqual(["a", "b", "c"]);
    expect(Object.fromEntries(numbers)).toEqual({ a: 1, b: 2, c: 3 });
    expect(newest?.id).toBe("c");
});

test("two briefs written at the same moment keep a stable order", () => {
    const at = "2026-12-08T09:00:00Z";
    expect(Object.fromEntries(briefVersions([run("z", at), run("m", at)]).numbers)).toEqual({
        m: 1,
        z: 2,
    });
    expect(briefVersions([]).newest).toBeUndefined();
});
