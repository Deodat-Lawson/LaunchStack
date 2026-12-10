/**
 * Review proof (Vantage v2 agent-output handling): decomposeReview() parses the
 * model reply with a bare JSON.parse. Common, otherwise-valid reply shapes —
 * a fenced ```json block (which the digest provider in this same vertical
 * already strips) or an object wrapper such as {"tasks":[...]} — yield an
 * empty plan after spending the initial and the repair call. createVantageV2Plan
 * then persists that empty plan and returns it forever (repository.create
 * returns the existing plan; there is no add-task or regenerate route).
 */
import { decomposeReview } from "~/server/vantage/v2/decompose";
import type { ReadWeeklyReview } from "~/server/vantage/weekly-review-repository";

const review = {
    report: { topics: [{ id: "topic-1" }] },
    evidence: { inputSnapshot: { sources: [{ ref: "doc:finance@v1" }] } },
} as unknown as ReadWeeklyReview;
const task = {
    topicId: "topic-1",
    title: "Compare budget options",
    description: "Compare the two budget options in the brief",
    acceptanceCriterion: "A side-by-side comparison",
    workType: "comparison",
    priority: "high",
    assigneeType: "persona",
    assigneeId: "analyst",
    refs: ["doc:finance@v1"],
};
const personas = [{ id: "analyst", name: "Analyst", role: "Compare evidence" }];
const run = (reply: string) => {
    const model = jest.fn(async () => reply);
    return decomposeReview(review, "owner", personas, [], model).then(result => ({
        result,
        model,
    }));
};

test("a bare JSON array produces the task with one model call (control)", async () => {
    const { result, model } = await run(JSON.stringify([task]));
    expect(result.tasks).toHaveLength(1);
    expect(model).toHaveBeenCalledTimes(1);
});

test("the same array inside a ```json fence produces an empty plan after two paid calls", async () => {
    const { result, model } = await run("```json\n" + JSON.stringify([task]) + "\n```");
    expect(result.tasks).toEqual([]);
    expect(result.discarded.map(d => d.reason)).toEqual([
        "task_proposal_empty",
        "task_repair_invalid",
    ]);
    expect(model).toHaveBeenCalledTimes(2);
});

test("an object wrapper {tasks:[...]} parses but is silently treated as zero proposals", async () => {
    const { result, model } = await run(JSON.stringify({ tasks: [task] }));
    expect(result.tasks).toEqual([]);
    expect(result.discarded.map(d => d.reason)).toEqual(["task_proposal_empty"]);
    expect(model).toHaveBeenCalledTimes(2);
});
