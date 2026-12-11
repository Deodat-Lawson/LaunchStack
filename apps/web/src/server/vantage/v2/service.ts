import { HumanMessage } from "@langchain/core/messages";
import { weeklyReviewDatabase, weeklyReviewServices } from "../weekly-review-service";
import type { VantagePlan } from "./contracts";
import { WeeklyReviewConflict, type WeeklyReviewActor } from "../weekly-review-types";
import { retryVantageContention } from "../weekly-review-contention";
import { createVantageV2Repository } from "./repository";
import { getVantageV2Settings } from "./settings";
import { decomposeReview } from "./decompose";
import { generateVantageV2Tasks } from "./model-journal";
export const vantageV2Repository = createVantageV2Repository(weeklyReviewDatabase);
const pendingPlans = new Map<string, Promise<{ plan: VantagePlan | null }>>();
export async function createVantageV2Plan(actor: WeeklyReviewActor, id: string) {
    const key = JSON.stringify([actor.companyId, actor.userId, id]);
    const pending = pendingPlans.get(key);
    if (pending) return pending;
    const work = (async () => {
        const existing = await vantageV2Repository.get(actor, id);
        if (existing.plan) return existing;
        const review = await weeklyReviewServices().repository.get(actor, id);
        const settings = await getVantageV2Settings(actor);
        const personas = settings.personas
            .filter(persona => settings.personaIds.includes(String(persona.id)))
            .map(persona => ({
                id: String(persona.id),
                name: String(persona.name).slice(0, 128),
                role: String(persona.role).slice(0, 128),
            }));
        const proposed = await decomposeReview(
            review,
            actor.userId,
            personas,
            settings.goals,
            prompt => generateVantageV2Tasks(actor, id, [new HumanMessage(prompt)])
        );
        // An empty plan would be saved for good (there is no regenerate), so a
        // decomposition that yields no task is refused and the owner can try again.
        if (!proposed.tasks.length) throw new WeeklyReviewConflict("plan_decomposition_empty", 503);
        return vantageV2Repository.create(actor, id, proposed);
    })();
    pendingPlans.set(key, work);
    try {
        return await work;
    } finally {
        if (pendingPlans.get(key) === work) pendingPlans.delete(key);
    }
}

export async function approveVantageV2Plan(
    actor: WeeklyReviewActor,
    id: string,
    version: number,
    hash: string
) {
    const result = await vantageV2Repository.approve(actor, id, version, hash);
    await wakeAssignments(
        actor,
        result.plan.tasks
            .filter(task => task.assigneeType === "persona" && task.status === "queued")
            .map(task => task.assigneeId)
    );
    return result;
}

export async function patchVantageV2Task(actor: WeeklyReviewActor, id: string, input: unknown) {
    const { plan, reassignedPersonaId } = await vantageV2Repository.patch(actor, id, input);
    if (reassignedPersonaId) await wakeAssignments(actor, [reassignedPersonaId]);
    return { plan };
}

export async function actVantageV2Task(actor: WeeklyReviewActor, id: string, input: unknown) {
    const result = await retryVantageContention("act_task", () =>
        vantageV2Repository.action(actor, id, input)
    );
    if (result.plan.tasks.some(task => task.id === id && task.status === "queued")) {
        try {
            const { wakeVantageTasks } = await import("./worker");
            await wakeVantageTasks([id]);
        } catch {
            console.warn("[vantage] task wake unavailable; owner can invoke queued task again");
        }
    }
    return result;
}

async function wakeAssignments(actor: WeeklyReviewActor, personaIds: readonly string[]) {
    if (personaIds.length) {
        try {
            const { wakeVantageAgents } = await import("./worker");
            await wakeVantageAgents(
                [...new Set(personaIds)].map(personaId => ({
                    companyId: actor.companyId,
                    ownerId: actor.userId,
                    personaId,
                })),
                "assignment"
            );
        } catch {
            console.warn("[vantage] assignment wake unavailable; queued tasks remain eligible");
        }
    }
}
