"use client";

/**
 * What a share from the row does (direction B):
 *
 * 1. the row gains the new faces at once (no wait, no reload);
 * 2. a confirmation names who it was shared with, with Undo;
 * 3. only the new people go to the server (`PATCH …/access`), and its
 *    answer — the row, and for a folder everything under it — replaces the
 *    guess. A failure puts the row back and says nothing changed.
 *
 * Undo takes off exactly who the answer says was added and puts back any
 * level the share raised.
 */

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { useRoleLabel } from "~/lib/authz/i18n";
import type { GrantLevel } from "~/lib/authz/permissions";

import { errorMessage, peopleApi, type ShareChangeInput } from "../settings/people/api";
import type { ItemAccessView, ShareChange, ShareRows, SharePrincipalView } from "../types";
import type { PickedEntry } from "./PeopleInput";
import type { RowShareHandler, RowShareTarget } from "./ShareBox";
import { namesForToast, shareOutcome } from "./shareWords";
import { startShareChange } from "./shareStateCache";

/** How long the confirmation (and its Undo) stays up. */
const UNDO_MS = 8000;

/** The row as it will look once the server agrees: the new people on it. */
export function optimisticAccess(
    access: ItemAccessView,
    people: readonly PickedEntry[],
    level: GrantLevel
): ItemAccessView {
    const existing = access.people ?? [];
    const has = (p: { principalType: string; principalId: string }) =>
        existing.some(e => e.principalType === p.principalType && e.principalId === p.principalId);
    const added: SharePrincipalView[] = people
        .filter(p => !has(p))
        .map(p => ({
            principalType: p.principalType,
            principalId: p.principalId,
            name: p.principalName,
            authUserId: p.authUserId ?? null,
            level,
        }));
    if (added.length === 0) return access;
    const people2 = [...existing, ...added];
    return {
        ...access,
        // Someone besides you can open it now — unless everyone already could.
        audience: access.audience === "workspace" ? "workspace" : "shared",
        principalCount: access.principalCount + added.length,
        people: access.audience === "workspace" ? access.people : people2.slice(0, 3),
        peopleCount:
            access.audience === "workspace"
                ? access.peopleCount
                : (access.peopleCount ?? existing.length) + added.length,
    };
}

/** The rows to patch for `target`, holding `access`. */
function rowsFor(target: RowShareTarget, access: ItemAccessView): ShareRows {
    return target.kind === "document"
        ? { folders: [], documents: [{ id: target.id, access }] }
        : { folders: [{ path: target.path, access }], documents: [] };
}

function send(target: RowShareTarget, body: ShareChangeInput): Promise<ShareChange> {
    return target.kind === "document"
        ? peopleApi.access.changeDocumentPeople(target.id, body)
        : peopleApi.access.changeFolderPeople(target.path, body);
}

const refOf = (p: { principalType: SharePrincipalView["principalType"]; principalId: string }) => ({
    principalType: p.principalType,
    principalId: p.principalId,
});

export function useRowShare({
    patchAccess,
    onChanged,
}: {
    /** `useWorkspaceData().patchAccess`: rows change in place; returns the undo. */
    patchAccess: (rows: ShareRows) => () => void;
    /** After the server has answered (a share or its undo) — a folder's open views re-read. */
    onChanged?: (target: RowShareTarget) => void;
}): RowShareHandler {
    const t = useTranslations("team.access");
    const tc = useTranslations("common");
    const roleLabel = useRoleLabel();

    return useCallback(
        (target, people, level, access) => {
            if (people.length === 0) return;
            const nameOf = (p: { principalType: string; principalId: string; name: string }) =>
                p.principalType === "role" ? roleLabel(p.principalId, p.name) : p.name;
            const picked = people.map(p =>
                nameOf({
                    principalType: p.principalType,
                    principalId: p.principalId,
                    name: p.principalName,
                })
            );

            /** Set once Undo is pressed: it runs once, and nothing offers it again. */
            let undoing = false;

            const putBack = access
                ? patchAccess(rowsFor(target, optimisticAccess(access, people, level)))
                : () => undefined;

            const toastId = toast.success(t("box.shared", { names: namesForToast(t, picked) }), {
                description: target.name,
                duration: UNDO_MS,
                action: { label: tc("actions.undo"), onClick: () => void undo() },
            });

            // An open Share dialog holds Save until this answers, then reads again.
            const finish = startShareChange();
            const done: Promise<ShareChange | null> = send(target, {
                add: people.map(p => ({ ...refOf(p), level })),
            }).then(
                change => {
                    patchAccess(change);
                    finish();
                    onChanged?.(target);
                    const outcome = shareOutcome(
                        t,
                        picked,
                        change.added.map(nameOf),
                        change.raised.map(nameOf)
                    );
                    if (outcome.kind === "already") {
                        // Nothing to undo: the confirmation says so instead.
                        // `action: undefined` takes the Undo off: an update keeps what it doesn't name.
                        toast.info(outcome.text, {
                            id: toastId,
                            description: target.name,
                            action: undefined,
                        });
                    } else if (
                        !undoing &&
                        change.added.length + change.raised.length !== people.length
                    ) {
                        // Some had it already: name only who the share changed
                        // (unless they pressed Undo meanwhile, which says what it did).
                        toast.success(outcome.text, {
                            id: toastId,
                            description: target.name,
                            duration: UNDO_MS,
                            action: { label: tc("actions.undo"), onClick: () => void undo() },
                        });
                    }
                    return change;
                },
                (err: unknown) => {
                    finish();
                    putBack();
                    toast.error(errorMessage(err, t("box.shareFailed", { name: target.name })), {
                        id: toastId,
                        description: undefined,
                        action: undefined,
                    });
                    return null;
                }
            );

            async function undo() {
                if (undoing) return;
                undoing = true;
                const change = await done;
                if (!change || (change.added.length === 0 && change.raised.length === 0)) return;
                const finishUndo = startShareChange();
                try {
                    const back = await send(target, {
                        remove: change.added.map(refOf),
                        set: change.raised.map(r => ({ ...refOf(r), level: r.from })),
                    });
                    patchAccess(back);
                    finishUndo();
                    onChanged?.(target);
                    toast(t("box.undone"), { description: target.name });
                } catch {
                    finishUndo();
                    toast.error(t("box.undoFailed"));
                }
            }
        },
        [patchAccess, onChanged, roleLabel, t, tc]
    );
}
