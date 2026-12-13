import * as React from "react";
import { Slot, Slottable } from "@radix-ui/react-slot";
import { type VariantProps } from "class-variance-authority";
import { ChevronLeft, ChevronRight, MoreHorizontal } from "lucide-react";

import { buttonVariants } from "~/components/ui/button";
import { cn } from "~/lib/utils";

/** Name the pager with `aria-label`: there is no default, so it reads in the page's language. */
function Pagination({ className, ...props }: React.ComponentProps<"nav">) {
    return (
        <nav
            data-slot="pagination"
            className={cn("mx-auto flex w-full justify-center", className)}
            {...props}
        />
    );
}

function PaginationContent({ className, ...props }: React.ComponentProps<"ul">) {
    return (
        <ul
            data-slot="pagination-content"
            className={cn("flex flex-row flex-wrap items-center justify-center gap-1", className)}
            {...props}
        />
    );
}

function PaginationItem(props: React.ComponentProps<"li">) {
    return <li data-slot="pagination-item" {...props} />;
}

type PaginationLinkProps = {
    isActive?: boolean;
    /** Render the child (an in-app link component) as the anchor instead of a plain `<a>`. */
    asChild?: boolean;
} & Pick<VariantProps<typeof buttonVariants>, "size"> &
    React.ComponentProps<"a">;

/**
 * A page number. Without an `href` (or a linking child) it is not a link —
 * pair that with `aria-disabled` for Previous on the first page.
 */
function PaginationLink({
    className,
    isActive,
    size = "icon",
    asChild = false,
    ...props
}: PaginationLinkProps) {
    const Comp = asChild ? Slot : "a";
    return (
        <Comp
            data-slot="pagination-link"
            data-active={isActive ? true : undefined}
            aria-current={isActive ? "page" : undefined}
            className={cn(
                buttonVariants({ variant: isActive ? "outline" : "ghost", size }),
                "tabular-nums aria-disabled:pointer-events-none aria-disabled:opacity-50",
                className
            )}
            {...props}
        />
    );
}

/** Previous; the visible label is its children, so it reads in the page's language. */
function PaginationPrevious({ className, children, ...props }: PaginationLinkProps) {
    return (
        <PaginationLink
            data-slot="pagination-previous"
            size="default"
            className={cn("gap-1 px-2.5", className)}
            {...props}
        >
            <ChevronLeft aria-hidden />
            <Slottable>{children}</Slottable>
        </PaginationLink>
    );
}

/** Next; the visible label is its children, so it reads in the page's language. */
function PaginationNext({ className, children, ...props }: PaginationLinkProps) {
    return (
        <PaginationLink
            data-slot="pagination-next"
            size="default"
            className={cn("gap-1 px-2.5", className)}
            {...props}
        >
            <Slottable>{children}</Slottable>
            <ChevronRight aria-hidden />
        </PaginationLink>
    );
}

/** Pages left out of the pager; `label` is read to screen readers in place of the dots. */
function PaginationEllipsis({
    className,
    label,
    ...props
}: React.ComponentProps<"span"> & { label: string }) {
    return (
        <span
            data-slot="pagination-ellipsis"
            className={cn("text-ink-3 flex size-9 items-center justify-center", className)}
            {...props}
        >
            <MoreHorizontal aria-hidden className="size-4" />
            <span className="sr-only">{label}</span>
        </span>
    );
}

export {
    Pagination,
    PaginationContent,
    PaginationLink,
    PaginationItem,
    PaginationPrevious,
    PaginationNext,
    PaginationEllipsis,
};
