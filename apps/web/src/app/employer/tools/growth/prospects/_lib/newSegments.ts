import { putHandoff, type SegmentDraftHandoff } from "~/lib/tool-app/handoff";

/**
 * Where text goes to be read into segments: the New segments review, with
 * only a handoff key in the location (the text itself stays in memory; see
 * ~/lib/tool-app/handoff). Chat's "Make segments", New segment and
 * first-run Home all open it this way.
 */
export function newSegmentsHref(handoff: SegmentDraftHandoff): string {
    return `/prospects/new?h=${encodeURIComponent(putHandoff(handoff))}`;
}
