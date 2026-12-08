/**
 * The words a share says back: "Dev Admin and Dev Member", "Ada, Ben, and
 * 2 others". Pure, so the wording is pinned by tests; the words are
 * `team.access` (pass its translator).
 */

import type { AccessTranslator } from "./audience";

/**
 * `names` joined as a sentence would: one, "A and B", "A, B, and C". With
 * `more`, the people not named are counted at the end: "A, B, and 3 others".
 */
export function joinNames(t: AccessTranslator, names: readonly string[], more = 0): string {
    const parts = [...names];
    if (more > 0) parts.push(t("list.others", { count: more }));
    if (parts.length === 0) return "";
    if (parts.length === 1) return parts[0]!;
    if (parts.length === 2) return t("list.pair", { first: parts[0]!, last: parts[1]! });
    return t("list.series", {
        rest: parts.slice(0, -1).join(t("list.separator")),
        last: parts[parts.length - 1]!,
    });
}

/** At most this many names in a confirmation; the rest are counted. */
const NAMED = 3;

/** "Dev Admin and Dev Member" for a confirmation, the tail counted past three names. */
export function namesForToast(t: AccessTranslator, names: readonly string[]): string {
    return joinNames(t, names.slice(0, NAMED), Math.max(0, names.length - NAMED));
}

/**
 * What a share from the row says once the server has answered: who was
 * added, or that they all had access already. `added` and `raised` are
 * names; an empty pair means nothing changed.
 */
export function shareOutcome(
    t: AccessTranslator,
    picked: readonly string[],
    added: readonly string[],
    raised: readonly string[]
): { kind: "shared" | "already"; text: string } {
    const changed = [...added, ...raised];
    if (changed.length === 0) {
        return { kind: "already", text: t("box.alreadyHad", { names: namesForToast(t, picked) }) };
    }
    return { kind: "shared", text: t("box.shared", { names: namesForToast(t, changed) }) };
}

interface SaveSide {
    general: "restricted" | "open";
    grants: readonly { principalType: string; principalId: string; principalName: string }[];
}

/**
 * The Share dialog's confirmation after Save, naming what changed: who was
 * added ("Shared “Plan” with Ada and Ben"), else what General access became,
 * else who was taken off — never the folder's label bent into a sentence.
 */
export function saveToast<G extends SaveSide["grants"][number]>(
    t: AccessTranslator,
    input: {
        name: string;
        open:
            | { kind: "workspace"; workspaceName: string }
            | { kind: "inherit"; folder: string; workspaceName?: string };
        before: { general: SaveSide["general"]; grants: readonly G[] };
        after: { general: SaveSide["general"]; grants: readonly G[] };
        nameOf: (grant: G) => string;
    }
): string {
    const key = (g: G) => `${g.principalType}:${g.principalId}`;
    const had = new Set(input.before.grants.map(key));
    const has = new Set(input.after.grants.map(key));
    const added = input.after.grants.filter(g => !had.has(key(g)));
    const removed = input.before.grants.filter(g => !has.has(key(g)));
    const name = input.name;

    if (added.length > 0) {
        return t("share.toast.sharedWith", {
            name,
            names: namesForToast(t, added.map(input.nameOf)),
        });
    }
    if (input.before.general !== input.after.general) {
        if (input.after.general === "restricted") return t("share.toast.nowRestricted", { name });
        return input.open.kind === "workspace"
            ? t("share.toast.nowEveryone", { name, workspace: input.open.workspaceName })
            : t("share.toast.nowFollows", { name, folder: input.open.folder });
    }
    if (removed.length > 0) {
        return t("share.toast.removed", {
            name,
            names: namesForToast(t, removed.map(input.nameOf)),
        });
    }
    return t("share.saved", { name });
}
