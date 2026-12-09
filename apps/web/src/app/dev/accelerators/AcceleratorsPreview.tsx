"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { AcceleratorsTool } from "~/app/employer/tools/accelerators/AcceleratorsTool";
import type { ToolHost } from "~/components/tool-app/nav";
import { Toaster } from "~/components/ui/sonner";

import { resetAcceleratorsSim, simulateAccelerators } from "./simulator";

/**
 * Mounts the real Accelerators tab with `/api/accelerators/*` answered by an
 * in-memory simulator. Installed at module scope so the first fetch the tab
 * makes is already intercepted. `?reset=1` clears it.
 */
let stubbed = false;
function stubApi() {
    if (stubbed || typeof window === "undefined") return;
    stubbed = true;
    const real = window.fetch.bind(window);
    window.fetch = async (input, init) => {
        const url =
            typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const simulated = await simulateAccelerators(
            new URL(url, "http://accelerators.local"),
            init,
            Date.now()
        );
        return simulated ?? real(input, init);
    };
}

stubApi();

export function AcceleratorsPreview({ at, reset }: { at: string; reset: boolean }) {
    const [ready, setReady] = useState(false);
    useEffect(() => {
        if (reset) resetAcceleratorsSim();
        setReady(true);
    }, [reset]);
    // Stands in for the workspace shell: links that would leave the tab say where they go.
    const host = useMemo<ToolHost>(
        () => ({
            active: true,
            request: { at, nonce: 1 },
            openHref: href => toast(`In the app this opens ${href}`),
            openTool: (toolId, toolAt) => toast(`In the app this opens ${toolId} at ${toolAt}`),
        }),
        [at]
    );
    if (!ready) return null;
    return (
        <div data-preview="accelerators" className="flex h-dvh flex-col">
            <div className="bg-warn-soft text-warn-ink border-warn/40 shrink-0 border-b px-4 py-1.5 text-center text-xs">
                Preview harness — no login, in-memory data. Programs are real public data; fit
                results, the tracker and past companies are invented. Scoring finishes after a few
                seconds. Add <span className="font-mono">?reset=1</span> to start over.
            </div>
            <div className="min-h-0 flex-1">
                <AcceleratorsTool host={host} />
            </div>
            <Toaster richColors position="top-right" />
        </div>
    );
}
