import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DeploymentGuide } from "../DeploymentGuide";
import { GUIDES, GUIDE_INDEX_ID, guideHref } from "../deploymentContent";

type Props = { params: Promise<{ section: string }> };

// One static page per guide. The first guide is /deployment itself (../page.tsx),
// so it is left out here. The site is a static export: these are the only
// section URLs there are, and anything else is the 404 page.
const SECTIONS = GUIDES.filter(guide => guide.id !== GUIDE_INDEX_ID);

export const dynamicParams = false;

export function generateStaticParams() {
    return SECTIONS.map(guide => ({ section: guide.id }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
    const { section } = await params;
    const guide = SECTIONS.find(item => item.id === section);
    if (!guide) return {};
    return {
        // ../layout.tsx's template turns this into "<title> — Deployment Guide | Launchstack".
        title: guide.title,
        description: guide.summary,
        alternates: { canonical: guideHref(guide.id) },
    };
}

export default async function DeploymentSectionPage({ params }: Props) {
    const { section } = await params;
    const guide = SECTIONS.find(item => item.id === section);
    if (!guide) notFound();
    return <DeploymentGuide guideId={guide.id} />;
}
