import * as React from "react";

import { cn } from "~/lib/utils";

// shadcn's Input (new-york), themed with the design tokens as in apps/web.
// forwardRef because this is React 18. No font size here: the default (16px
// on phones so iOS does not zoom into the field, 14px from md) is the
// [data-slot="input"] rule in src/styles/tailwind.css, so a size the caller
// passes wins at every width.
const Input = React.forwardRef<HTMLInputElement, React.ComponentProps<"input">>(
    ({ className, type, ...props }, ref) => {
        return (
            <input
                ref={ref}
                type={type}
                data-slot="input"
                className={cn(
                    "border-line bg-panel text-ink placeholder:text-ink-3 flex h-9 w-full min-w-0 rounded-md border px-3 py-1 outline-none transition-[color,box-shadow] disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50",
                    "focus-visible:border-brand focus-visible:ring-brand/50 focus-visible:ring-[3px]",
                    className
                )}
                {...props}
            />
        );
    }
);

Input.displayName = "Input";

export { Input };
