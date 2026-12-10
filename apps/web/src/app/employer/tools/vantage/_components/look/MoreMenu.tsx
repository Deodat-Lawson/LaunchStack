"use client";

import { Fragment, type ReactNode } from "react";
import { Ellipsis } from "lucide-react";

import { Button } from "~/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { cn } from "~/lib/utils";

export type MoreMenuItem = {
    key: string;
    label: string;
    icon?: ReactNode;
    onSelect: () => void;
    /** Removes or cancels something: red, and after a divider. */
    destructive?: boolean;
    disabled?: boolean;
};

/**
 * The "…" on a row, a chart or the plan: the actions that are not the row's
 * main one. Destructive items sit last, after a divider. The trigger is 28px
 * (40px on a phone) and says what it is for in its label ("More: cancel this
 * task"), since the glyph alone does not. The menu is portaled out of the
 * tool's container, so its 40px phone items go by the viewport, not `@max-sm`.
 */
export function MoreMenu({
    label,
    items,
    disabled,
    className,
}: {
    label: string;
    items: MoreMenuItem[];
    disabled?: boolean;
    className?: string;
}) {
    const plain = items.filter(item => !item.destructive);
    const destructive = items.filter(item => item.destructive);
    return (
        <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={label}
                    disabled={(disabled ?? false) || items.length === 0}
                    className={cn(
                        "text-ink-2 data-[state=open]:bg-line-2 data-[state=open]:text-ink @max-sm:size-10 size-7 shrink-0",
                        className
                    )}
                >
                    <Ellipsis aria-hidden="true" />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-[232px]">
                {plain.map(item => (
                    <DropdownMenuItem
                        key={item.key}
                        disabled={item.disabled}
                        onSelect={item.onSelect}
                        className="text-[13px] max-[519px]:min-h-10"
                    >
                        {item.icon}
                        {item.label}
                    </DropdownMenuItem>
                ))}
                {destructive.map((item, index) => (
                    <Fragment key={item.key}>
                        {index === 0 && plain.length > 0 ? <DropdownMenuSeparator /> : null}
                        <DropdownMenuItem
                            variant="destructive"
                            disabled={item.disabled}
                            onSelect={item.onSelect}
                            className="text-[13px] max-[519px]:min-h-10"
                        >
                            {item.icon}
                            {item.label}
                        </DropdownMenuItem>
                    </Fragment>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
