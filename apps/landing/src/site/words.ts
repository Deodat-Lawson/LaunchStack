/**
 * Small helpers for reading the content catalogues by the structure in
 * src/site/content/model.ts. The keys they read are the shared ones every
 * page relies on (BUILD.md, "Shared keys"):
 *
 *   apps.<id>.name · .tagline · .headline · .journey.<n>.title
 *   apps.groups.<groupId>.name · .line
 *   jobs.<id>.name · .outcome
 *   guides.<sectionId>.title · guides.groups.<groupId>
 *
 * scripts/site.test.ts checks that both languages have every one of them.
 */
import type { AppModel } from "~/site/content/model";

/** A translator for one namespace (what getTranslations returns), as far as these helpers use it. */
export type Words = (key: string, values?: Record<string, string | number>) => string;

/** An app's journey step titles, in order. */
export function journeyTitles(apps: Words, model: AppModel): string[] {
    return model.steps.map((_, i) => apps(`${model.id}.journey.${i}.title`));
}
