/**
 * A job's stops in the address: #stop-1 is the first stop, #stop-2 the
 * second, and #end the end-of-the-line card. Stops are counted from 0 in code
 * and from 1 in the address. Shared by JobStops and the link helpers.
 */

const END = "end";

/** The stop an address's fragment names (from 0); `count` is the end card. Unknown: the first stop. */
export function stopFromHash(hash: string, count: number): number {
    const raw = hash.replace(/^#/, "");
    if (raw === END) return count;
    const match = /^stop-(\d+)$/.exec(raw);
    if (!match) return 0;
    const n = Number(match[1]) - 1;
    return n >= 0 && n < count ? n : 0;
}

/** The fragment, with its #, for stop `at` (from 0); `count` or more is the end card. */
export function hashForStop(at: number, count: number): string {
    return at >= count ? `#${END}` : `#stop-${at + 1}`;
}
