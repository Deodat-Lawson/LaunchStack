/**
 * Icons by name, for server components: a Lucide name ("zap"), one of the two
 * app marks ("mark:growth", "mark:vantage") or a brand mark ("brand:github").
 * They come from the same generated set the samples use
 * (src/samples/icons.ts, built from lucide-react's own data), so an app's
 * icon is the same glyph in the menu, on its page and inside its sample.
 *
 * Each icon is a <use> of the site's sprite (src/site/icon-sprite.ts), so it
 * costs a page about a hundred bytes. Server-only by use: this ships no
 * JavaScript. A client component that needs an icon receives it rendered, as
 * a prop, or imports lucide-react itself.
 */
import { cn } from "~/lib/utils";
import { app, type AppId } from "~/site/content/model";

import { iconHref } from "./icon-sprite";

export function Icon({
    name,
    size = 16,
    className,
}: {
    name: string;
    size?: number;
    className?: string;
}) {
    return (
        <svg
            width={size}
            height={size}
            aria-hidden="true"
            focusable="false"
            className={cn("ls-icon", className)}
        >
            <use href={iconHref(name)} />
        </svg>
    );
}

/**
 * An app's icon on its tile. `morph` names the tile for the page transition
 * (view-transition-name: app-<id>), so the tile travels from a card to the
 * app page's hero. Only one element per page may carry it, and never one in
 * a menu: pass it on the card that links to the app and on the app page's
 * hero tile, nowhere else.
 */
export function AppTile({
    id,
    size = 36,
    morph = false,
    className,
}: {
    id: AppId;
    size?: number;
    morph?: boolean;
    className?: string;
}) {
    const glyph = Math.round(size * 0.5);
    return (
        <span
            aria-hidden="true"
            className={cn("b-tile", className)}
            data-morph={morph ? "" : undefined}
            style={{
                ["--tile" as string]: `${size}px`,
                ...(morph ? { viewTransitionName: `app-${id}` } : null),
            }}
        >
            <svg width={glyph} height={glyph} focusable="false">
                <use href={iconHref(app(id).icon)} />
            </svg>
        </span>
    );
}
