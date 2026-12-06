import { Suspense } from "react";
import { DeploymentGuide } from "./DeploymentGuide";
import { LegacySectionForward } from "./LegacySectionForward";
import { GUIDE_INDEX_ID } from "./deploymentContent";
import { LEGACY_SECTION_SCRIPT } from "./legacySection";

// The guide's front page. Every other section is a page of its own under
// [section]/. Old `?section=<id>` links land here and are forwarded to that
// page: by the inline script on a normal page load, by LegacySectionForward
// on a navigation inside the site.
export default function DeploymentPage() {
    return (
        <>
            <script
                id="legacy-section-forward"
                dangerouslySetInnerHTML={{ __html: LEGACY_SECTION_SCRIPT }}
            />
            <Suspense fallback={null}>
                <LegacySectionForward />
            </Suspense>
            <DeploymentGuide guideId={GUIDE_INDEX_ID} />
        </>
    );
}
