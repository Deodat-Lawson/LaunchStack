import { iconSprite } from "~/site/icon-sprite";

// The site's icon sprite (src/site/icon-sprite.ts), written to out/icons.svg
// at build time. Pages draw icons from it with <use>, by an address that
// carries the sprite's hash, so it can be cached for good.
export const dynamic = "force-static";

export function GET() {
    return new Response(iconSprite().svg, {
        headers: { "Content-Type": "image/svg+xml" },
    });
}
