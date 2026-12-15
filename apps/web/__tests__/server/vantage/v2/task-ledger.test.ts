import { randomUUID } from "node:crypto";
import {
    TASK_LEDGER_MAX_BYTES,
    TASK_LEDGER_MAX_ENTRIES,
} from "@launchstack/pipelines/vantage/weekly-review-task-ledger";
import { packTaskLedger } from "~/server/vantage/v2/task-ledger";

const asOf = "2026-11-30T10:00:00.000Z";
const rows = (count: number, status: string) =>
    Array.from({ length: count }, () => ({
        id: randomUUID(),
        brief_id: randomUUID(),
        status,
        assignee_type: "persona",
        title: "Private task title",
        result: "Private draft",
    }));

it("caps task count and records truncation without copying private task content", () => {
    const input = rows(25, "completed");
    const ledger = packTaskLedger(input, asOf);
    expect(ledger).toMatchObject({ asOf, truncated: true });
    expect(ledger.entries).toHaveLength(TASK_LEDGER_MAX_ENTRIES);
    expect(ledger.entries[0]).toEqual({
        taskId: input[0]?.id,
        briefId: input[0]?.brief_id,
        status: "accepted",
    });
});

it("also enforces the serialized UTF-8 cap without changing input order", () => {
    const input = rows(TASK_LEDGER_MAX_ENTRIES, "running");
    const ledger = packTaskLedger(input, asOf);
    expect(ledger.truncated).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(ledger))).toBeLessThanOrEqual(TASK_LEDGER_MAX_BYTES);
    expect(ledger.entries.map(task => task.taskId)).toEqual(
        input.slice(0, ledger.entries.length).map(task => task.id)
    );
});
