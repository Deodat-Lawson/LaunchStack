import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/** Class names, joined and de-duplicated by Tailwind group (the kit's one copy). */
export function cn(...inputs: ClassValue[]) {
    return twMerge(clsx(inputs));
}
