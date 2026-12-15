import type { Metadata } from "next";

// `default` is the guide's front page (/deployment); `template` titles each
// section page (/deployment/<id>), which only supplies its own name. Both end
// in the site name the root layout appends everywhere else.
export const metadata: Metadata = {
    title: {
        default: "Deployment Guide — Self-Host Launchstack",
        template: "%s — Deployment Guide | Launchstack",
    },
    description:
        "Deploy the current Launchstack app and worker. Configure Docker, chat models, embeddings, storage, document services, and workspace connections.",
    alternates: { canonical: "/deployment" },
};

export default function DeploymentLayout({ children }: { children: React.ReactNode }) {
    return children;
}
