import { createHash } from "node:crypto";

import type { OrgProfile } from "../types";
import type { FitInputVersions } from "./fit";

/** Object keys are canonical; array order (including ordered Form Fields) is significant. */
function canonicalJson(value: unknown): string {
    if (value === null || typeof value === "string" || typeof value === "boolean")
        return JSON.stringify(value);
    if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
    if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
        return `{${Object.keys(value)
            .sort()
            .map(
                key =>
                    `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`
            )
            .join(",")}}`;
    }
    throw new TypeError("Only finite JSON values can be hashed");
}

/** SHA-256 over deterministic canonical JSON, shared by imports and stale-input checks. */
export function hashValue(value: unknown): string {
    return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

/**
 * What a fit result was scored from. Rebuilding an unchanged profile only moves
 * `builtAt`, which must not make every saved result out of date.
 */
export function hashProfile(profile: OrgProfile): string {
    return hashValue(
        Object.fromEntries(Object.entries(profile).filter(([key]) => key !== "builtAt"))
    );
}

/**
 * The `programHash` a fit result is saved with and compared against: everything about
 * the Program that grading reads. A changed catalogue row, an imported dossier, or a
 * newly collected or re-embedded portfolio therefore makes a saved result out of date
 * (`program_changed`). `undefined` means neither a dossier nor a portfolio.
 * Results saved while this was the catalogue `contentHash` alone read out of date once;
 * that one re-score is accepted. Kept here, beside `node:crypto`, so the browser-safe
 * `fit.ts` never imports it.
 */
export function fitInputHash(contentHash: string, versions: FitInputVersions | undefined): string {
    return hashValue({
        program: contentHash,
        dossier: versions?.dossierHash ?? null,
        portfolio: versions?.portfolioHash ?? null,
    });
}
