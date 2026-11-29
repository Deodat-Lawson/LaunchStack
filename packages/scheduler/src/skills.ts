/**
 * Skills: instructions an agent is given, with the tools they come with.
 *
 * Input:  a skill object, or a Markdown file in the SKILL.md shape (a short
 *         front matter with `name` and `description`, then the instructions).
 * Does:   validates it, and offers one skill every scheduled agent needs.
 * Output: `SkillDefinition`s a workflow lists under `agent.skills`.
 *
 * Nothing here loads files: a subapp reads its own Markdown (the way the
 * repo explainer and distribution playbooks already do) and passes the text.
 */
import { defineAgentTool } from "@launchstack/llm";
import { z } from "zod";

import { WorkflowDefinitionError } from "./errors";
import { canonicalTimeZone } from "./schedule/timezone";
import type { SkillDefinition } from "./workflow";

const SKILL_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function defineSkill(skill: SkillDefinition): SkillDefinition {
    if (!SKILL_ID.test(skill.id)) {
        throw new WorkflowDefinitionError(
            `A skill id must be 1-64 characters: lowercase letters, digits, "-" or "_" (got "${skill.id}")`
        );
    }
    if (skill.instructions.trim() === "") {
        throw new WorkflowDefinitionError(`Skill "${skill.id}" has no instructions`);
    }
    return {
        ...skill,
        title: skill.title.trim() || skill.id,
        description: skill.description.trim(),
        instructions: skill.instructions.trim(),
    };
}

/**
 * Read a skill from Markdown:
 *
 *     ---
 *     name: weekly-agenda
 *     description: How to draft the weekly agenda from this week's evidence.
 *     ---
 *     # Drafting the agenda
 *     …instructions…
 *
 * `name` becomes the id (lowercased, spaces to dashes) unless `id` is given.
 * Only `name`/`title`/`description` are read from the front matter; anything
 * else there is ignored rather than guessed at.
 */
export function parseSkillMarkdown(
    markdown: string,
    overrides: Partial<Pick<SkillDefinition, "id" | "title" | "tools">> = {}
): SkillDefinition {
    const text = markdown.replace(/^﻿/, "");
    const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
    const meta: Record<string, string> = {};
    if (match) {
        for (const line of match[1]!.split(/\r?\n/)) {
            const field = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line);
            if (!field) continue;
            meta[field[1]!.toLowerCase()] = field[2]!.trim().replace(/^(["'])(.*)\1$/, "$2");
        }
    }
    const body = (match ? text.slice(match[0].length) : text).trim();
    const name = meta.name ?? meta.title ?? "";
    const id =
        overrides.id ??
        name
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, "-")
            .replace(/^-+|-+$/g, "");
    if (!id)
        throw new WorkflowDefinitionError("A skill needs a name in its front matter, or an id");
    return defineSkill({
        id,
        title: overrides.title ?? meta.title ?? name ?? id,
        description: meta.description ?? "",
        instructions: body,
        tools: overrides.tools,
    });
}

const currentTimeInput = z.object({
    timeZone: z
        .string()
        .optional()
        .describe('IANA time zone such as "America/New_York". Omit for UTC.'),
});

/**
 * Knowing what day it is. A model does not; a scheduled agent has to, since
 * "this week" and "since the last run" mean nothing without it. The tool
 * answers with the time its phase began, by the scheduler's clock: every call
 * within one phase gets the same answer, and a later phase, or the same
 * phase tried again, gets its own.
 */
export const clockSkill: SkillDefinition = defineSkill({
    id: "clock",
    title: "Date and time",
    description: "Find out the current date and time, and the slot this run is for.",
    instructions: [
        "You do not know today's date on your own. Before you say anything that depends on",
        'the date ("today", "this week", "overdue", "since last time"), call `current_time`.',
        "It also tells you the scheduled slot this run is for, which can be earlier than now",
        "when the run is catching up after a gap. Report dates in full (for example",
        "2026-11-24), not as relative words alone.",
    ].join("\n"),
    tools: context => [
        defineAgentTool({
            name: "current_time",
            description:
                "Returns the current date and time, the weekday, and the scheduled slot this run is for.",
            inputSchema: currentTimeInput,
            run: input => {
                let timeZone = "UTC";
                if (input.timeZone) {
                    // The same rule as a schedule's zone: IANA names only. `Intl`
                    // alone would read "BST" as Dhaka and answer with confidence.
                    try {
                        timeZone = canonicalTimeZone(input.timeZone);
                    } catch {
                        return {
                            content: `"${input.timeZone}" is not an IANA time zone. Try "UTC" or a name like "Europe/London".`,
                            isError: true,
                        };
                    }
                }
                const describe = (date: Date) =>
                    new Intl.DateTimeFormat("en-US", {
                        timeZone,
                        dateStyle: "full",
                        timeStyle: "long",
                    }).format(date);
                return {
                    content: JSON.stringify({
                        timeZone,
                        now: context.now.toISOString(),
                        nowLocal: describe(context.now),
                        scheduledFor: context.scheduledInstant.toISOString(),
                        scheduledForLocal: describe(context.scheduledInstant),
                        missedSlots: context.missedSlots,
                    }),
                };
            },
        }),
    ],
});
