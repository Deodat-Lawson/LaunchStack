/**
 * Regression (durability review V7): decomposeReview() reads common reply
 * shapes — a fenced ```json block, prose around the JSON, or an object wrapper
 * such as {"tasks":[...]} — instead of turning them into an empty plan after two
 * paid calls; and createVantageV2Plan never saves an empty plan.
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

test("the same array inside a ```json fence produces the task with one call", async () => {
    const { result, model } = await run("```json\n" + JSON.stringify([task]) + "\n```");
    expect(result.tasks).toHaveLength(1);
    expect(result.discarded).toEqual([]);
    expect(model).toHaveBeenCalledTimes(1);
});

test("an object wrapper {tasks:[...]} produces the task with one call", async () => {
    const { result, model } = await run(JSON.stringify({ tasks: [task] }));
    expect(result.tasks).toHaveLength(1);
    expect(model).toHaveBeenCalledTimes(1);
});

test("prose around the array still yields the task", async () => {
    const { result } = await run("Here are the tasks:\n" + JSON.stringify([task]) + "\nDone.");
    expect(result.tasks).toHaveLength(1);
});

test("a reply with no JSON is repaired once and then reported", async () => {
    const { result, model } = await run("I cannot do that.");
    expect(result.tasks).toEqual([]);
    expect(result.discarded.map(d => d.reason)).toEqual([
        "task_proposal_empty",
        "task_repair_invalid",
    ]);
    expect(model).toHaveBeenCalledTimes(2);
});
