/**
 * The Share dialog's memory of what it last loaded, and how changes made
 * before a fresh load lands are carried onto it.
 *
 * Opening the dialog again shows the last copy at once while the fresh one
 * loads. Anything that changes who has access — a share from the row, its
 * Undo, the dialog's own Save — forgets every copy, because a folder's
 * change also changes what the files under it say.
 */

import type { GrantLevel, PrincipalType } from "~/lib/authz/permissions";

import { entryKey } from "./principalDirectory";

interface GrantLike {
    principalType: PrincipalType;
    principalId: string;
    level: GrantLevel;
}

interface SideLike<G extends GrantLike> {
    general: "restricted" | "open";
    grants: readonly G[];
}

const copies = new Map<string, unknown>();

export function rememberShareState<S>(key: string, state: S): void {
    copies.set(key, state);
}

export function recallShareState<S>(key: string): S | undefined {
    return copies.get(key) as S | undefined;
}

/** Forget every copy: who has access changed somewhere. */
export function forgetShareStates(): void {
    copies.clear();
}

const RANK: Record<GrantLevel, number> = { view: 0, edit: 1, manage: 2 };

/**
 * Carry the changes made between `base` (what the dialog showed when they
 * started) and `edited` (what it shows now) onto `loaded` (what the server
 * just said). Someone added is added, unless they already have more; a level
 * changed is changed; someone taken off is taken off; General access moves
 * only if they moved it. Everyone else is as the server says.
 */
export function rebaseShareEdits<G extends GrantLike>(
    base: SideLike<G>,
    edited: SideLike<G>,
    loaded: SideLike<G>
): { general: "restricted" | "open"; grants: G[] } {
    const key = (g: GrantLike) => entryKey(g.principalType, g.principalId);
    const before = new Map(base.grants.map(g => [key(g), g]));
    const after = new Map(edited.grants.map(g => [key(g), g]));

    const grants: G[] = [];
    const placed = new Set<string>();
    for (const grant of loaded.grants) {
        const k = key(grant);
        const was = before.get(k);
        const now = after.get(k);
        if (was && !now) continue; // taken off
        placed.add(k);
        if (now && was && now.level !== was.level) {
            grants.push({ ...grant, level: now.level }); // level changed
        } else if (now && !was && RANK[now.level] > RANK[grant.level]) {
            grants.push({ ...grant, level: now.level }); // added at more than they had
        } else {
            grants.push(grant);
        }
    }
    for (const grant of edited.grants) {
        const k = key(grant);
        if (placed.has(k) || before.has(k)) continue;
        grants.push(grant); // added
    }

    return {
        general: edited.general !== base.general ? edited.general : loaded.general,
        grants,
    };
}
