"use client";

import {
    forwardRef,
    useEffect,
    useImperativeHandle,
    useRef,
    useState,
    type CSSProperties,
} from "react";

import type { Locale } from "~/i18n/locales";
import { cn } from "~/lib/utils";
import type { MountedSample } from "~/samples/runtime";
import type { AppId } from "~/site/content/model";

/** The words a sample's frame shows, in the page's language (common.sample). */
export interface SampleLabels {
    /** The tag in the sample's window ("Sample data"). */
    data: string;
    loading: string;
    failed: string;
}

export interface SampleHostHandle {
    /**
     * Show step `i` (from 0). `instant` draws the step's final state at once.
     * Called before the sample has loaded, the step is shown when it has.
     */
    setStep: (i: number, o?: { instant?: boolean }) => void;
}

export interface SampleHostProps {
    /** The sample to show: src/samples/<id>.ts. */
    id: AppId;
    locale: Locale;
    labels: SampleLabels;
    /**
     * The step to show. Each time the sample is mounted it opens on this step
     * at once; when it changes later, the sample moves to it (animated).
     */
    step?: number;
    /** The height the slot keeps before the sample loads, and the sample window's minimum (--d-h). */
    height?: number;
    /**
     * A height-limited slot (.d-fit, beside a journey): a sample taller than
     * its window scrolls inside it. Either way, what each step rings is
     * brought into view after the step (D.fitSoon).
     */
    fit?: boolean;
    /** Called once the sample is on screen, with its number of steps. */
    onReady?: (info: { steps: number }) => void;
    className?: string;
}

type Status = "waiting" | "loading" | "ready" | "failed";

const load = () => import("./load");

/**
 * A working sample of an app on a page. It loads the sample only when the
 * slot comes near the viewport (an IntersectionObserver, no scroll handler),
 * then mounts it with the sample runtime: words from the sample's catalogue
 * through next-intl's createTranslator, hand-off buttons that open the other
 * app's page in the same language.
 *
 *   <SampleHost ref={host} id="extract" locale={locale} labels={labels} fit />
 *   host.current?.setStep(2);
 *
 * The slot is the sample's own element: React renders nothing inside it, and
 * the runtime owns its children once mounted. Until then it holds its height
 * and says it is loading (the words come in as data-status, drawn by CSS).
 */
export const SampleHost = forwardRef<SampleHostHandle, SampleHostProps>(function SampleHost(
    { id, locale, labels, step = 0, height = 500, fit = false, onReady, className },
    ref
) {
    const el = useRef<HTMLDivElement>(null);
    const ctl = useRef<MountedSample | null>(null);
    const fitter = useRef<((node: HTMLElement) => void) | null>(null);
    // The step to show when the sample (next) mounts.
    const pending = useRef(step);
    const first = useRef(true);
    const ready = useRef(onReady);
    ready.current = onReady;
    const [status, setStatus] = useState<Status>("waiting");

    // After every step, D.fitSoon brings what the step rings into view: in the
    // sample's window when the slot is height-limited (.d-fit), and in any
    // column of the sample that scrolls on its own. The samples leave this to
    // their host, as the sample harness does.
    function show(i: number, instant: boolean) {
        pending.current = i;
        const node = el.current;
        const sample = ctl.current;
        if (!node || !sample) return;
        sample.setStep(i, { instant });
        fitter.current?.(node);
    }

    useImperativeHandle(ref, () => ({
        setStep: (i, o) => show(i, !!o?.instant),
    }));

    // Mount when near the viewport; a new id mounts that sample in the same slot.
    useEffect(() => {
        const node = el.current;
        if (!node) return;
        let cancelled = false;
        let mounted: MountedSample | null = null;
        let observer: IntersectionObserver | null = null;

        const start = () => {
            setStatus(current => (current === "ready" ? current : "loading"));
            load()
                .then(async ({ loadSample, mountSample, fitSoon }) => {
                    const loaded = await loadSample(id, locale);
                    if (cancelled) return;
                    mounted = mountSample(loaded, id, node, locale, labels.data);
                    ctl.current = mounted;
                    fitter.current = fitSoon;
                    mounted.setStep(pending.current, { instant: true });
                    fitSoon(node);
                    setStatus("ready");
                    ready.current?.({ steps: mounted.steps });
                })
                .catch(() => {
                    if (!cancelled) setStatus("failed");
                });
        };

        if (typeof IntersectionObserver === "undefined") start();
        else {
            observer = new IntersectionObserver(
                entries => {
                    if (!entries.some(entry => entry.isIntersecting)) return;
                    observer?.disconnect();
                    start();
                },
                { rootMargin: "600px 0px" }
            );
            observer.observe(node);
        }
        return () => {
            cancelled = true;
            observer?.disconnect();
            mounted?.destroy();
            ctl.current = null;
        };
        // labels.data is read when the sample mounts; a change of it alone
        // does not remount the sample.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [id, locale]);

    // A new `step` after the first render moves the mounted sample there.
    useEffect(() => {
        if (first.current) {
            first.current = false;
            return;
        }
        show(step, false);
    }, [step]);

    return (
        <div
            ref={el}
            className={cn("ls-sample", fit && "d-fit", className)}
            style={{ "--d-h": `${height}px` } as CSSProperties}
            data-sample={id}
            data-status={
                status === "failed"
                    ? labels.failed
                    : status === "ready"
                      ? undefined
                      : labels.loading
            }
            aria-busy={status === "loading" || status === "waiting" ? true : undefined}
        />
    );
});
