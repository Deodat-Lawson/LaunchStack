import { describe, expect, it } from "vitest";

import { WorkflowDefinitionError, WorkflowNotRegisteredError } from "./errors";
import { parseSkillMarkdown, clockSkill, defineSkill } from "./skills";
import { workflowContext as testContext } from "./testing";
import {
    createWorkflowRegistry,
    defineWorkflow,
    isValidChildKey,
    type WorkflowDefinition,
} from "./workflow";

const agent = { prompts: { system: "You are a careful analyst." } };

const workflow = (overrides: Partial<WorkflowDefinition> = {}): WorkflowDefinition => ({
    subapp: "vantage",
    name: "weekly-agenda",
    version: "1",
    agent,
    ...overrides,
});

describe("defineWorkflow", () => {
    it("accepts a workflow with a model, prompts and skills", () => {
        const defined = defineWorkflow(
            workflow({ agent: { ...agent, model: { route: "reasoning" }, skills: [clockSkill] } })
        );
        expect(defined.subapp).toBe("vantage");
    });

    it.each([
        ["a subapp with capitals", { subapp: "Vantage" }],
        ["a name with spaces", { name: "weekly agenda" }],
        ["no version", { version: " " }],
        ["a very long version", { version: "v".repeat(65) }],
        ["a queued expiry under a minute", { queuedExpiryMs: 30_000 }],
        ["a queued expiry that is not a number", { queuedExpiryMs: Number.NaN }],
        ["no system prompt", { agent: { prompts: { system: "  " } } }],
        [
            "two skills with one id",
            { agent: { ...agent, skills: [clockSkill, { ...clockSkill, title: "Again" }] } },
        ],
        [
            "a skill without instructions",
            {
                agent: {
                    ...agent,
                    skills: [{ id: "empty", title: "E", description: "", instructions: " " }],
                },
            },
        ],
    ])("refuses %s", (_label, overrides) => {
        expect(() => defineWorkflow(workflow(overrides as Partial<WorkflowDefinition>))).toThrow(
            WorkflowDefinitionError
        );
    });

    it("needs every phase in code when there is no agent", () => {
        const code = {
            plan: async () => ({ kind: "result" as const, result: 1 }),
            runChild: async () => 1,
            synthesize: async () => 1,
        };
        expect(() => defineWorkflow(workflow({ agent: undefined, ...code }))).not.toThrow();
        expect(() =>
            defineWorkflow(workflow({ agent: undefined, plan: code.plan, runChild: code.runChild }))
        ).toThrow(/must define plan, runChild and synthesize/);
    });

    it("defers checking a loader function to the run", () => {
        expect(() =>
            defineWorkflow(workflow({ agent: () => ({ prompts: { system: "" } }) }))
        ).not.toThrow();
    });
});

describe("workflow registry", () => {
    it("registers, finds and lists workflows by subapp and name", () => {
        const registry = createWorkflowRegistry([workflow()]);
        registry.register(workflow({ name: "triage" }));
        expect(registry.has("vantage", "weekly-agenda")).toBe(true);
        expect(registry.has("vantage", "missing")).toBe(false);
        expect(registry.has("prospects", "weekly-agenda")).toBe(false);
        expect(registry.get("vantage", "triage")?.name).toBe("triage");
        expect(registry.list().map(w => `${w.subapp}/${w.name}`)).toEqual([
            "vantage/weekly-agenda",
            "vantage/triage",
        ]);
    });

    it("refuses a duplicate unless told to replace", () => {
        const registry = createWorkflowRegistry([workflow()]);
        expect(() => registry.register(workflow({ version: "2" }))).toThrow(/already registered/);
        registry.register(workflow({ version: "2" }), { replace: true });
        expect(registry.require("vantage", "weekly-agenda").version).toBe("2");
    });

    it("names what is missing", () => {
        const registry = createWorkflowRegistry();
        expect(() => registry.require("vantage", "nope")).toThrow(WorkflowNotRegisteredError);
        expect(() => registry.require("vantage", "nope")).toThrow(
            'No workflow "nope" is registered for subapp "vantage"'
        );
    });

    it("validates what it is given", () => {
        expect(() => createWorkflowRegistry([workflow({ subapp: "Bad Name" })])).toThrow(
            WorkflowDefinitionError
        );
    });
});

describe("child task ids", () => {
    it.each(["pricing", "part-1", "a", "risk_review", "0"])("accepts %s", id => {
        expect(isValidChildKey(id)).toBe(true);
    });
    it.each(["", "Pricing", "has space", "-leading", "x".repeat(41), 5, null])("refuses %s", id => {
        expect(isValidChildKey(id)).toBe(false);
    });
});

describe("skills", () => {
    it("reads a skill from Markdown with front matter", () => {
        const skill = parseSkillMarkdown(
            [
                "---",
                "name: Weekly Agenda",
                'description: "How to draft the agenda from this week\'s evidence."',
                "license: ignored",
                "---",
                "# Drafting the agenda",
                "",
                "Pick three to five topics.",
            ].join("\n")
        );
        expect(skill).toMatchObject({
            id: "weekly-agenda",
            title: "Weekly Agenda",
            description: "How to draft the agenda from this week's evidence.",
            instructions: "# Drafting the agenda\n\nPick three to five topics.",
        });
    });

    it("takes the id and tools from the caller when given", () => {
        const skill = parseSkillMarkdown("Just the instructions.\r\n", {
            id: "plain",
            title: "Plain",
            tools: [],
        });
        expect(skill).toMatchObject({
            id: "plain",
            title: "Plain",
            instructions: "Just the instructions.",
        });
    });

    it("refuses Markdown it cannot name, and a skill with no instructions", () => {
        expect(() => parseSkillMarkdown("No front matter here.")).toThrow(WorkflowDefinitionError);
        expect(() => parseSkillMarkdown("---\nname: Empty\n---\n")).toThrow(/no instructions/);
        expect(() =>
            defineSkill({ id: "Bad Id", title: "x", description: "", instructions: "y" })
        ).toThrow(WorkflowDefinitionError);
    });

    it("the clock skill answers from the run's own clock", async () => {
        const context = testContext({
            now: new Date("2026-11-24T06:30:00.000Z"),
            scheduledInstant: new Date("2026-11-23T14:00:00.000Z"),
            missedSlots: 2,
        });
        const tools = typeof clockSkill.tools === "function" ? clockSkill.tools(context) : [];
        expect(tools.map(tool => tool.name)).toEqual(["current_time"]);
        const tool = tools[0]!;

        const utc = JSON.parse((await tool.run({}, {})).content) as Record<string, unknown>;
        expect(utc).toMatchObject({
            timeZone: "UTC",
            now: "2026-11-24T06:30:00.000Z",
            scheduledFor: "2026-11-23T14:00:00.000Z",
            missedSlots: 2,
        });
        expect(String(utc.nowLocal)).toContain("Tuesday, November 24, 2026");

        const newYork = JSON.parse(
            (await tool.run({ timeZone: "America/New_York" }, {})).content
        ) as Record<string, unknown>;
        expect(newYork.timeZone).toBe("America/New_York");
        expect(String(newYork.nowLocal)).toContain("1:30:00 AM");

        const bad = await tool.run({ timeZone: "Mars/Olympus" }, {});
        expect(bad.isError).toBe(true);
        expect(bad.content).toContain("not an IANA time zone");
    });

    it("the clock skill takes the zones a schedule takes, and no others", async () => {
        const context = testContext({ now: new Date("2026-07-01T12:00:00.000Z") });
        const [tool] = typeof clockSkill.tools === "function" ? clockSkill.tools(context) : [];
        // `Intl` alone would answer "BST" with Dhaka's clock: 6 in the evening, not 1 in the afternoon.
        for (const abbreviation of ["BST", "IST", "PST", "+05:30"]) {
            const refused = await tool!.run({ timeZone: abbreviation }, {});
            expect(refused.isError).toBe(true);
            expect(refused.content).toContain(`"${abbreviation}" is not an IANA time zone`);
        }
        const london = JSON.parse(
            (await tool!.run({ timeZone: "europe/london" }, {})).content
        ) as Record<string, unknown>;
        expect(london.timeZone).toBe("Europe/London");
        expect(String(london.nowLocal)).toContain("1:00:00 PM");
    });
});
