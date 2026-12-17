import * as React from "react";

import { cn } from "~/lib/utils";

// shadcn's Textarea (new-york), themed with the design tokens as in apps/web.
// Its default font size is the [data-slot="textarea"] rule in
// src/styles/tailwind.css (16px on phones, 14px from md).
const Textarea = React.forwardRef<HTMLTextAreaElement, React.ComponentProps<"textarea">>(
    ({ className, ...props }, ref) => {
        return (
            <textarea
                ref={ref}
                data-slot="textarea"
                className={cn(
                    "border-line bg-panel text-ink placeholder:text-ink-3 flex min-h-16 w-full rounded-md border px-3 py-2 outline-none transition-[color,box-shadow] disabled:cursor-not-allowed disabled:opacity-50",
                    "focus-visible:border-brand focus-visible:ring-brand/50 focus-visible:ring-[3px]",
                    className
                )}
                {...props}
            />
        );
    }
);

Textarea.displayName = "Textarea";

export { Textarea };
