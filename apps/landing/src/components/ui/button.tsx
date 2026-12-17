import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "~/lib/utils";

// shadcn's Button (new-york), themed with the design tokens and tuned to the
// site's look: `default` is the accent call to action, `outline` the quiet
// panel button beside it, `ghost` the header's icon buttons. Links that look
// like buttons use `asChild` (or `buttonVariants`) on a plain <a>.
const buttonVariants = cva(
    "inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:pointer-events-none disabled:opacity-50 [&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0",
    {
        variants: {
            variant: {
                default: "bg-brand text-brand-fg hover:bg-brand-hi",
                outline: "border border-line bg-panel text-ink hover:border-ink-4",
                ghost: "text-ink-2 hover:bg-surface-2 hover:text-ink",
                link: "text-brand-ink underline-offset-4 hover:underline",
            },
            size: {
                default: "h-9 px-4",
                sm: "h-8 gap-1.5 px-3",
                lg: "h-11 px-[18px] text-[15px] font-semibold",
                icon: "size-9",
            },
        },
        defaultVariants: {
            variant: "default",
            size: "default",
        },
    }
);

const Button = React.forwardRef<
    HTMLButtonElement,
    React.ComponentProps<"button"> &
        VariantProps<typeof buttonVariants> & {
            asChild?: boolean;
        }
>(({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return (
        <Comp
            ref={ref}
            data-slot="button"
            className={cn(buttonVariants({ variant, size, className }))}
            {...props}
        />
    );
});

Button.displayName = "Button";

export { Button, buttonVariants };
