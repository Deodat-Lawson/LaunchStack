"use client";

/**
 * Everyone you can share with, loaded once per page and matched in memory.
 *
 * The Share box and dialog used to search the server on every focus and
 * every keystroke (180 ms debounce, then the round trip), so the list was
 * empty for most of a second each time it opened. The workspace's members,
 * groups and roles fit in one answer for any workspace this app serves, so
 * they are fetched once — when a share control is first hovered, focused or
 * opened — and every keystroke after that filters locally. A workspace too
 * big for one answer (`complete: false`) still searches the server for what
 * the local list may be missing.
 */

import { useEffect, useState, useSyncExternalStore } from "react";

import type { PrincipalType } from "~/lib/authz/permissions";

import { peopleApi, type Principals } from "../settings/people/api";

/** One person, group or role, ready to pick. */
export interface DirectoryEntry {
    principalType: PrincipalType;
    principalId: string;
    principalName: string;
    /** People: their auth subject id, for their photo. */
    authUserId?: string | null;
    /** People: their email, shown beside the name and matched on. */
    email?: string | null;
}

export interface PrincipalDirectory {
    entries: DirectoryEntry[];
    /** False when the server cut the list short: matching must also ask the server. */
    complete: boolean;
}

/** How many of each kind the one load asks for. */
export const DIRECTORY_LIMIT = 500;
/** Kept this long; a share box opened later sees people who joined since. */
const TTL_MS = 5 * 60 * 1000;

export function entryKey(type: PrincipalType, id: string): string {
    return `${type}:${id}`;
}

export function directoryFrom(
    res: Principals,
    limit: number,
    roleName: (slug: string, name: string) => string = (_slug, name) => name
): PrincipalDirectory {
    const entries: DirectoryEntry[] = [
        ...res.users.map(u => ({
            principalType: "user" as const,
            principalId: String(u.id),
            principalName: u.name || u.email,
            authUserId: u.authUserId ?? null,
            email: u.email,
        })),
        ...res.groups.map(g => ({
            principalType: "group" as const,
            principalId: String(g.id),
            principalName: g.name,
        })),
        ...res.roles.map(r => ({
            principalType: "role" as const,
            principalId: r.slug,
            principalName: roleName(r.slug, r.name),
        })),
    ];
    return {
        entries,
        complete: res.users.length < limit && res.groups.length < limit && res.roles.length < limit,
    };
}

const KIND_ORDER: Record<PrincipalType, number> = { user: 0, group: 1, role: 2 };

/**
 * The entries `query` matches, best first. A person whose name, any word of
 * it, or email starts with it comes before any group or role: "ad" + Enter
 * picks Dev Admin, not everyone with the Admin role. Then groups and roles
 * that start with it, then anything that has it anywhere. Within a step: a
 * name that starts with it, then a word that does, then by name. An empty
 * query matches nothing — the list only opens once you type.
 */
export function matchDirectory(
    entries: readonly DirectoryEntry[],
    query: string,
    exclude: ReadonlySet<string>,
    max = 8
): DirectoryEntry[] {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const ranked = rankDirectory(entries, q, exclude);
    return ranked.slice(0, max);
}

/**
 * The first few entries with nothing typed — people, then groups, then
 * roles, by name — for a list that opens on focus (the Share dialog).
 */
export function browseDirectory(
    entries: readonly DirectoryEntry[],
    exclude: ReadonlySet<string>,
    max = 8
): DirectoryEntry[] {
    return entries
        .filter(e => !exclude.has(entryKey(e.principalType, e.principalId)))
        .sort(
            (a, b) =>
                KIND_ORDER[a.principalType] - KIND_ORDER[b.principalType] ||
                a.principalName.localeCompare(b.principalName)
        )
        .slice(0, max);
}

function rankDirectory(
    entries: readonly DirectoryEntry[],
    q: string,
    exclude: ReadonlySet<string>
): DirectoryEntry[] {
    const ranked: { entry: DirectoryEntry; rank: number }[] = [];
    for (const entry of entries) {
        if (exclude.has(entryKey(entry.principalType, entry.principalId))) continue;
        const name = entry.principalName.toLowerCase();
        const email = (entry.email ?? "").toLowerCase();
        let rank: number;
        if (name.startsWith(q)) rank = 0;
        else if (name.split(/[\s._-]+/).some(word => word.startsWith(q)) || email.startsWith(q))
            rank = 1;
        else if (name.includes(q) || email.includes(q)) rank = 2;
        else continue;
        ranked.push({ entry, rank });
    }
    // A person who matches at a word start outranks a group or role that
    // matches better: sharing is mostly with people, and a role is many.
    const step = (r: { entry: DirectoryEntry; rank: number }) =>
        r.rank === 2 ? 2 : r.entry.principalType === "user" ? 0 : 1;
    ranked.sort(
        (a, b) =>
            step(a) - step(b) ||
            a.rank - b.rank ||
            KIND_ORDER[a.entry.principalType] - KIND_ORDER[b.entry.principalType] ||
            a.entry.principalName.localeCompare(b.entry.principalName)
    );
    return ranked.map(r => r.entry);
}

// ---------------------------------------------------------------------------
// The page's one copy
// ---------------------------------------------------------------------------

interface Snapshot {
    directory: PrincipalDirectory | null;
    error: boolean;
}

let snapshot: Snapshot = { directory: null, error: false };
let inflight: Promise<PrincipalDirectory | null> | null = null;
let loadedAt = 0;
/** Bumped by every reset, so a load started before it is dropped when it lands. */
let generation = 0;
/** The workspace the copy belongs to, once the page has said. */
let heldFor: string | number | null = null;
const listeners = new Set<() => void>();

function publish(next: Snapshot) {
    snapshot = next;
    for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/**
 * Start (or reuse) the one load. Safe to call on every hover: it does
 * nothing while a fresh copy is held or a load is under way.
 */
export function preloadPrincipalDirectory(): Promise<PrincipalDirectory | null> {
    if (snapshot.directory && Date.now() - loadedAt < TTL_MS) {
        return Promise.resolve(snapshot.directory);
    }
    if (inflight) return inflight;
    const started = generation;
    const load = peopleApi.access
        .principals("", DIRECTORY_LIMIT)
        .then(res => {
            if (started !== generation) return null;
            const directory = directoryFrom(res, DIRECTORY_LIMIT);
            loadedAt = Date.now();
            publish({ directory, error: false });
            return directory;
        })
        .catch(() => {
            if (started === generation) publish({ directory: snapshot.directory, error: true });
            return null;
        })
        .finally(() => {
            if (inflight === load) inflight = null;
        });
    inflight = load;
    return load;
}

/** Forget the copy — the active workspace changed, or a test starts clean. */
export function resetPrincipalDirectory(): void {
    generation += 1;
    inflight = null;
    loadedAt = 0;
    heldFor = null;
    publish({ directory: null, error: false });
}

/**
 * Tie the copy to the page's workspace: switching workspace keeps this
 * module alive (client-side navigation), so a copy loaded in one would
 * otherwise offer its people in the next.
 */
export function useDirectoryWorkspace(workspaceId: string | number | null | undefined): void {
    useEffect(() => {
        if (workspaceId == null) return;
        if (heldFor !== null && heldFor !== workspaceId) resetPrincipalDirectory();
        heldFor = workspaceId;
    }, [workspaceId]);
}

/** The directory, loading it when `enabled` (a share box is open). */
export function usePrincipalDirectory(enabled = true): Snapshot & { loading: boolean } {
    const current = useSyncExternalStore(
        subscribe,
        () => snapshot,
        () => snapshot
    );
    const missing = !current.directory;
    // Again whenever the copy goes (a workspace switch resets it while a box is open).
    useEffect(() => {
        if (enabled) void preloadPrincipalDirectory();
    }, [enabled, missing]);
    return { ...current, loading: enabled && !current.directory && !current.error };
}

/**
 * The matches for `query`: from memory at once, and — when the directory is
 * incomplete or failed to load — from the server as well, merged in when it
 * answers. Never empties the list while the server is asked.
 */
export function useDirectoryMatches(
    query: string,
    exclude: ReadonlySet<string>,
    enabled = true,
    /** With nothing typed, offer the first few entries instead of nothing. */
    browse = false
): { matches: DirectoryEntry[]; loading: boolean; error: boolean } {
    const { directory, error, loading } = usePrincipalDirectory(enabled);
    const [remote, setRemote] = useState<{ query: string; entries: DirectoryEntry[] } | null>(null);
    const q = query.trim();
    const needsServer = Boolean(q) && (error || (directory !== null && !directory.complete));

    useEffect(() => {
        if (!needsServer) return;
        let cancelled = false;
        const timer = setTimeout(() => {
            peopleApi.access
                .principals(q)
                .then(res => {
                    if (!cancelled)
                        setRemote({ query: q, entries: directoryFrom(res, Infinity).entries });
                })
                .catch(() => undefined);
        }, 150);
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [q, needsServer]);

    const local = directory?.entries ?? [];
    const fromServer = remote && remote.query === q ? remote.entries : [];
    const seen = new Set(local.map(e => entryKey(e.principalType, e.principalId)));
    const merged = [
        ...local,
        ...fromServer.filter(e => !seen.has(entryKey(e.principalType, e.principalId))),
    ];
    const asked = Boolean(q) || browse;
    return {
        matches: q
            ? matchDirectory(merged, q, exclude)
            : browse
              ? browseDirectory(merged, exclude)
              : [],
        loading: loading && asked,
        error: error && fromServer.length === 0 && asked,
    };
}
