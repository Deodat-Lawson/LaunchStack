/**
 * The Share dialog's memory of what it last loaded, and how changes made
 * before a fresh load lands are carried onto it.
 *
 * Opening the dialog again shows the last copy at once while the fresh one
 * loads. Anything that changes who has access — a share from the row, its
 * Undo, the dialog's own Save — forgets every copy, because a folder's
 * change also changes what the files under it say. A share from the row
 * while the dialog is open makes it read again (`startShareChange`).
 */

import { useEffect } from "react";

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

/** One key per item, the same in the box and the dialog: "document:5", "folder:Launch". */
export function shareTargetKey(
    target: { kind: "folder"; path: string } | { kind: "document" | "chat"; id: number | string }
): string {
    return target.kind === "folder" ? `folder:${target.path}` : `${target.kind}:${target.id}`;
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

// ---------------------------------------------------------------------------
// Shares from the row while the dialog is open
// ---------------------------------------------------------------------------

/**
 * Row shares and Undos on their way to the server, and how many have
 * answered. An open dialog holds Save while one is on its way and reads
 * again when one answers, so its Save never writes back a list the row has
 * since changed.
 */
export interface ShareChanges {
    inFlight: number;
    landed: number;
}

let changes: ShareChanges = { inFlight: 0, landed: 0 };
const listeners = new Set<() => void>();

function publish(next: ShareChanges): void {
    changes = next;
    for (const listener of listeners) listener();
}

export function subscribeShareChanges(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function shareChangesNow(): ShareChanges {
    return changes;
}

/**
 * A change of who has access is on its way. Call what this returns once the
 * server has answered, either way: every remembered copy is forgotten and an
 * open dialog reads again (an answer that failed may still have landed).
 */
export function startShareChange(): () => void {
    publish({ ...changes, inFlight: changes.inFlight + 1 });
    let finished = false;
    return () => {
        if (finished) return;
        finished = true;
        copies.clear();
        publish({ inFlight: changes.inFlight - 1, landed: changes.landed + 1 });
    };
}

// ---------------------------------------------------------------------------
// "More settings" from the row's box
// ---------------------------------------------------------------------------

interface HandOver<P> {
    people: readonly P[];
    level: GrantLevel;
    at: number;
}

/** A hand-over the dialog didn't take at once (it never opened) is dropped. */
const HAND_OVER_MS = 5000;

const handOvers = new Map<string, HandOver<unknown>>();

/** The names picked in the row's box, for the dialog "More settings" opens next. */
export function handOverPicked<P>(key: string, people: readonly P[], level: GrantLevel): void {
    if (people.length === 0) handOvers.delete(key);
    else handOvers.set(key, { people, level, at: Date.now() });
}

/** What the box handed over for `key`, once: taken, it is gone. */
export function takeHandOver<P>(key: string): HandOver<P> | undefined {
    const handOver = handOvers.get(key) as HandOver<P> | undefined;
    handOvers.delete(key);
    return handOver && Date.now() - handOver.at < HAND_OVER_MS ? handOver : undefined;
}

/** The workspace the copies and hand-overs belong to, once the page has said. */
let heldFor: string | number | null = null;

/**
 * Tie the copies to the page's workspace: switching workspace keeps this
 * module alive (client-side navigation), so a folder of the same name in the
 * next one would otherwise open showing this one's people.
 */
export function useShareStateWorkspace(workspaceId: string | number | null | undefined): void {
    useEffect(() => {
        if (workspaceId == null) return;
        if (heldFor !== null && heldFor !== workspaceId) {
            copies.clear();
            handOvers.clear();
        }
        heldFor = workspaceId;
    }, [workspaceId]);
}

const RANK: Record<GrantLevel, number> = { view: 0, edit: 1, manage: 2 };

/** view < edit < manage. */
export function levelRank(level: GrantLevel): number {
    return RANK[level];
}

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
