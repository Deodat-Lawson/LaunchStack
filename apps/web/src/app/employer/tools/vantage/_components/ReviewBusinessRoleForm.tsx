"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { Button } from "~/components/ui/button";
import { ConfirmDialog } from "~/components/ui/confirm-dialog";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { cn } from "~/lib/utils";
import type {
    WeeklyReviewRoleDto,
    WeeklyReviewRoleInput,
} from "~/server/vantage/weekly-review-client-types";

import { useVantageFormat } from "../_lib/format";
import { CheckRow, Field, FormCard, QuietEmpty, ghostSm, lines, outlineSm } from "./context/fields";

type BusinessRoleContext = WeeklyReviewRoleDto["role"];
type BusinessRoleInput =
    Exclude<WeeklyReviewRoleInput, { role: null }> extends infer T
        ? Omit<T, "expectedVersion">
        : never;

const ROLE_LENGTH = 80;
const LIST_LIMIT = 8;
const ITEM_LENGTH = 160;

/**
 * "Your role": not set yet, set (with Change and Clear), or the form. The
 * form saves only once you confirm the lists are current; Clear asks first.
 * `disabled` blocks every change while one is saving; `readOnly` hides the
 * actions for someone who cannot change their role.
 */
export function ReviewBusinessRoleForm({
    role,
    disabled,
    readOnly = false,
    onSave,
}: {
    role: BusinessRoleContext | null;
    disabled: boolean;
    readOnly?: boolean;
    onSave: (role: BusinessRoleInput | null) => Promise<void>;
}) {
    const t = useTranslations("vantage.context");
    const tw = useTranslations("vantage.weeklyReview");
    const fmt = useVantageFormat();
    const [editing, setEditing] = useState(false);
    const [clearOpen, setClearOpen] = useState(false);

    if (editing && !readOnly)
        return (
            <RoleEditor
                role={role}
                disabled={disabled}
                onCancel={() => setEditing(false)}
                onSave={onSave}
            />
        );

    if (!role)
        return (
            <QuietEmpty>
                <p>{t("role.notSet")}</p>
                {readOnly ? null : (
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className={cn(outlineSm, "mt-2.5")}
                        disabled={disabled}
                        onClick={() => setEditing(true)}
                    >
                        {t("role.set")}
                    </Button>
                )}
            </QuietEmpty>
        );

    const list = (items: string[]) => (items.length ? fmt.list(items) : t("role.none"));
    return (
        <div className="border-line bg-panel mt-3 rounded-xl border px-[18px] py-4">
            <p className="text-ink break-words text-[16px] font-semibold leading-[22px]">
                {role.primaryRole}
            </p>
            <dl className="@max-sm:grid-cols-1 @max-sm:gap-y-0.5 mt-2 grid grid-cols-[120px_minmax(0,1fr)] gap-x-4 gap-y-2 text-[14px] leading-[21px]">
                <dt className="text-ink-3 text-[13px] leading-[21px]">
                    {tw("businessResponsibilities")}
                </dt>
                <dd className="text-ink min-w-0 break-words">{list(role.responsibilities)}</dd>
                <dt className="text-ink-3 @max-sm:mt-2 text-[13px] leading-[21px]">
                    {tw("businessPriorities")}
                </dt>
                <dd className="text-ink min-w-0 break-words">{list(role.priorities)}</dd>
            </dl>
            {readOnly ? null : (
                <div className="mt-3.5 flex flex-wrap items-center gap-2">
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className={outlineSm}
                        aria-label={t("role.changeName")}
                        disabled={disabled}
                        onClick={() => setEditing(true)}
                    >
                        {t("role.change")}
                    </Button>
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className={ghostSm}
                        aria-label={t("role.clearName")}
                        disabled={disabled}
                        onClick={() => setClearOpen(true)}
                    >
                        {t("role.clear")}
                    </Button>
                </div>
            )}
            <ConfirmDialog
                open={clearOpen}
                onOpenChange={setClearOpen}
                title={tw("clearRoleTitle")}
                description={tw("clearRoleDescription")}
                confirmLabel={tw("clearBusinessRole")}
                destructive
                onConfirm={() => {
                    if (!disabled && !readOnly) void onSave(null);
                }}
            />
        </div>
    );
}

/** The role, its responsibilities and priorities (one per line), and the confirm box. */
function RoleEditor({
    role,
    disabled,
    onCancel,
    onSave,
}: {
    role: BusinessRoleContext | null;
    disabled: boolean;
    onCancel: () => void;
    onSave: (role: BusinessRoleInput | null) => Promise<void>;
}) {
    const t = useTranslations("vantage.context");
    const tw = useTranslations("vantage.weeklyReview");
    const [primaryRole, setPrimaryRole] = useState(role?.primaryRole ?? "");
    const [responsibilities, setResponsibilities] = useState(
        role?.responsibilities.join("\n") ?? ""
    );
    const [priorities, setPriorities] = useState(role?.priorities.join("\n") ?? "");
    const [confirmed, setConfirmed] = useState(false);
    const responsibilityLines = lines(responsibilities);
    const priorityLines = lines(priorities);
    const valid =
        primaryRole.trim().length > 0 &&
        primaryRole.trim().length <= ROLE_LENGTH &&
        responsibilityLines.length <= LIST_LIMIT &&
        priorityLines.length <= LIST_LIMIT &&
        [...responsibilityLines, ...priorityLines].every(line => line.length <= ITEM_LENGTH);
    const dirty =
        primaryRole.trim() !== (role?.primaryRole ?? "") ||
        JSON.stringify(responsibilityLines) !== JSON.stringify(role?.responsibilities ?? []) ||
        JSON.stringify(priorityLines) !== JSON.stringify(role?.priorities ?? []);

    return (
        <FormCard label={tw("yourRole")} className="mt-3">
            <Field htmlFor="weekly-review-business-role" label={tw("primaryBusinessRole")}>
                <Input
                    id="weekly-review-business-role"
                    // Opened on request: the field it opened is where you type next.
                    autoFocus
                    value={primaryRole}
                    maxLength={ROLE_LENGTH}
                    disabled={disabled}
                    className="@max-sm:h-10"
                    onChange={event => {
                        setPrimaryRole(event.target.value);
                        setConfirmed(false);
                    }}
                />
            </Field>
            <div className="@max-sm:grid-cols-1 grid grid-cols-2 gap-x-4 gap-y-3">
                <Field
                    htmlFor="weekly-review-responsibilities"
                    label={tw("businessResponsibilities")}
                >
                    <Textarea
                        id="weekly-review-responsibilities"
                        value={responsibilities}
                        disabled={disabled}
                        aria-describedby="weekly-review-role-limits"
                        className="min-h-[60px] leading-[21px]"
                        onChange={event => {
                            setResponsibilities(event.target.value);
                            setConfirmed(false);
                        }}
                    />
                </Field>
                <Field htmlFor="weekly-review-priorities" label={tw("businessPriorities")}>
                    <Textarea
                        id="weekly-review-priorities"
                        value={priorities}
                        disabled={disabled}
                        aria-describedby="weekly-review-role-limits"
                        className="min-h-[60px] leading-[21px]"
                        onChange={event => {
                            setPriorities(event.target.value);
                            setConfirmed(false);
                        }}
                    />
                </Field>
            </div>
            <p id="weekly-review-role-limits" className="text-ink-3 text-[12px] leading-[17px]">
                {t("role.hint")}
            </p>
            <CheckRow
                className="text-ink-2 !mt-2"
                label={t("role.confirm")}
                checked={confirmed}
                disabled={disabled}
                onCheckedChange={setConfirmed}
            />
            <div className="!mt-3.5 flex flex-wrap items-center gap-2">
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className={outlineSm}
                    disabled={disabled || !confirmed || !valid || !dirty}
                    onClick={() =>
                        void onSave({
                            primaryRole: primaryRole.trim(),
                            responsibilities: responsibilityLines,
                            priorities: priorityLines,
                            confirmed: true,
                        })
                    }
                >
                    {tw("saveBusinessRole")}
                </Button>
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className={ghostSm}
                    // A save on its way may fail: keep the form open to come back to.
                    disabled={disabled}
                    onClick={onCancel}
                >
                    {t("cancel")}
                </Button>
            </div>
        </FormCard>
    );
}
