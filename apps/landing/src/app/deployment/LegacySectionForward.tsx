"use client";

import { useLayoutEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { legacySectionTarget } from "./legacySection";

/**
 * Forwards an old `/deployment?section=<id>` link reached by a navigation
 * inside the loaded site, where LEGACY_SECTION_SCRIPT (which only runs when
 * the HTML is parsed) never gets a turn. `replace`, so Back does not land on
 * the old address again. Renders nothing.
 *
 * Reading the query string keeps this component out of the static HTML, so
 * its parent wraps it in <Suspense>; the guide beside it is unaffected.
 */
export function LegacySectionForward() {
    const router = useRouter();
    const search = useSearchParams().toString();
    useLayoutEffect(() => {
        const target = legacySectionTarget(search, window.location.hash);
        if (target !== null) router.replace(target);
    }, [router, search]);
    return null;
}
