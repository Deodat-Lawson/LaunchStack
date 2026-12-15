jest.mock("~/server/vantage/weekly-review-service", () => ({
    weeklyReviewDatabase: {},
    weeklyReviewServices: jest.fn(),
}));
jest.mock("~/server/vantage/v2/repository", () => ({
    createVantageV2Repository: jest.fn(() => ({
        get: jest.fn(),
        create: jest.fn(),
        approve: jest.fn(),
        patch: jest.fn(),
    })),
}));
jest.mock("~/server/vantage/v2/settings", () => ({
    getVantageV2Settings: jest.fn(),
}));
jest.mock("~/server/vantage/v2/model-journal", () => ({
    generateVantageV2Tasks: jest.fn(),
}));
jest.mock("~/server/vantage/v2/worker", () => ({ wakeVantageAgents: jest.fn() }));

import { weeklyReviewServices } from "~/server/vantage/weekly-review-service";
import { getVantageV2Settings } from "~/server/vantage/v2/settings";
import { generateVantageV2Tasks } from "~/server/vantage/v2/model-journal";
import {
    approveVantageV2Plan,
    createVantageV2Plan,
    patchVantageV2Task,
    vantageV2Repository,
} from "~/server/vantage/v2/service";
import { wakeVantageAgents } from "~/server/vantage/v2/worker";
import type { VantageTask } from "~/server/vantage/v2/contracts";

test("decomposition receives only selected active company personas with their roles", async () => {
    const actor = { companyId: "1", userId: "owner" };
    jest.mocked(vantageV2Repository.get).mockResolvedValue({
        plan: null,
        carryover: [],
        unavailableCarryoverCount: 0,
    });
    jest.mocked(weeklyReviewServices).mockReturnValue({
        repository: {
            get: jest.fn(async () => ({
                report: { topics: [{ id: "topic" }] },
                evidence: { inputSnapshot: { sources: [] } },
            })),
        },
    } as unknown as ReturnType<typeof weeklyReviewServices>);
    jest.mocked(getVantageV2Settings).mockResolvedValue({
        goals: [],
        personaIds: ["selected", "archived"],
        personas: [
            { id: "selected", name: "Analyst", role: "Compare operational risks" },
            { id: "unselected", name: "Writer", role: "Draft reports" },
        ],
    });
    jest.mocked(generateVantageV2Tasks).mockResolvedValue(
        JSON.stringify([
            {
                topicId: "topic",
                title: "Compare risks",
                description: "Compare the frozen evidence.",
                acceptanceCriterion: "A cited comparison.",
                priority: "medium",
                assigneeType: "persona",
                assigneeId: "selected",
                refs: [],
                workType: "comparison",
            },
        ])
    );
    await createVantageV2Plan(actor, "review");
    const content = jest.mocked(generateVantageV2Tasks).mock.calls[0]?.[2][0]?.content;
    if (typeof content !== "string") throw new Error("Expected a text decomposition prompt");
    const prompt = JSON.parse(content);
    expect(prompt.personas).toEqual([
        { id: "selected", name: "Analyst", role: "Compare operational risks" },
    ]);
    expect(vantageV2Repository.create).toHaveBeenCalledWith(
        actor,
        "review",
        expect.objectContaining({
            tasks: [expect.objectContaining({ assigneeType: "persona", assigneeId: "selected" })],
        })
    );
});

test("approval wakes the queued persona while todo stays with the owner", async () => {
    const owner: VantageTask = {
        id: "owner-task",
        parentId: null,
        topicId: "topic",
        title: "Make the decision",
        description: "Choose an approach.",
        acceptanceCriterion: "Document the chosen approach.",
        workType: "human_action",
        priority: "medium",
        assigneeType: "owner",
        assigneeId: "owner",
        status: "todo",
        version: 2,
        refs: [],
        provenance: "proposal",
    };
    jest.mocked(vantageV2Repository.approve).mockResolvedValue({
        plan: {
            id: "plan",
            reviewId: "review",
            version: 1,
            hash: "hash",
            approvedVersion: 1,
            approvedHash: "hash",
            tasks: [
                owner,
                {
                    ...owner,
                    id: "persona-task",
                    workType: "analysis",
                    assigneeType: "persona",
                    assigneeId: "analyst",
                    status: "queued",
                },
            ],
            discarded: [],
        },
    });
    await approveVantageV2Plan({ companyId: "1", userId: "owner" }, "review", 1, "hash");
    expect(wakeVantageAgents).toHaveBeenCalledTimes(1);
    expect(wakeVantageAgents).toHaveBeenCalledWith(
        [{ companyId: "1", ownerId: "owner", personaId: "analyst" }],
        "assignment"
    );
});

test("reassignment wakes the new persona while the edited plan awaits approval", async () => {
    jest.mocked(wakeVantageAgents).mockClear();
    const plan = {
        id: "plan",
        reviewId: "review",
        version: 2,
        hash: "changed",
        approvedVersion: null,
        approvedHash: null,
        tasks: [],
        discarded: [],
    };
    jest.mocked(vantageV2Repository.patch).mockResolvedValue({
        plan,
        reassignedPersonaId: "writer",
    });
    const result = await patchVantageV2Task({ companyId: "1", userId: "owner" }, "task", {});
    expect(result).toEqual({ plan });
    expect(wakeVantageAgents).toHaveBeenCalledWith(
        [{ companyId: "1", ownerId: "owner", personaId: "writer" }],
        "assignment"
    );
});

test("a decomposition that yields no task is refused and nothing is saved", async () => {
    const actor = { companyId: "1", userId: "owner" };
    jest.mocked(vantageV2Repository.get).mockResolvedValue({
        plan: null,
        carryover: [],
        unavailableCarryoverCount: 0,
    });
    jest.mocked(vantageV2Repository.create).mockClear();
    jest.mocked(weeklyReviewServices).mockReturnValue({
        repository: {
            get: jest.fn(async () => ({
                report: { topics: [{ id: "topic" }] },
                evidence: { inputSnapshot: { sources: [] } },
            })),
        },
    } as unknown as ReturnType<typeof weeklyReviewServices>);
    jest.mocked(getVantageV2Settings).mockResolvedValue({
        goals: [],
        personaIds: [],
        personas: [],
    });
    jest.mocked(generateVantageV2Tasks).mockResolvedValue("I could not find any tasks.");
    await expect(createVantageV2Plan(actor, "review-empty")).rejects.toMatchObject({
        code: "plan_decomposition_empty",
        status: 503,
    });
    expect(vantageV2Repository.create).not.toHaveBeenCalled();
});
