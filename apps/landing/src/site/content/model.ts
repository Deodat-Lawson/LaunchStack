/*
 * The site's structure: which apps and jobs exist, their addresses, groups,
 * icons, journey steps, hand-offs and the stops along each job. Words are not
 * here: every name, sentence and label is in the catalogues
 * (src/messages/<locale>/*.json), keyed by these ids.
 *
 * Generated once from the prototypes' content model (job
 * 2026-11-24-landing-app-redesign, artifact/shared/content.js); edit it here
 * from now on.
 */

export type AppId =
    | "chat"
    | "knowledge"
    | "mindmap"
    | "extract"
    | "scenarios"
    | "meetings"
    | "proposals"
    | "investors"
    | "growth"
    | "vantage"
    | "sharing"
    | "models"
    | "assistants"
    | "selfhost";
export type GroupId = "know" | "decide" | "grow" | "platform";
export type JobId =
    | "answer"
    | "contracts"
    | "raise"
    | "grant"
    | "decide"
    | "map"
    | "buyers"
    | "week"
    | "assistant"
    | "own";
export type GuideSectionId =
    | "main"
    | "docker"
    | "production"
    | "local-dev"
    | "ai-providers"
    | "storage"
    | "auth"
    | "workers"
    | "processing"
    | "connections"
    | "capabilities"
    | "operations"
    | "vercel";
/** The deployment guide's groups (catalogue: guides.groups.<id>). */
export type GuideGroupId = "start" | "configure" | "operate";
/** The pricing page's columns (catalogue: pricing.plans.<id>). */
export type PlanId = "hosted" | "self" | "cloud";

export interface StepModel {
    /** The part of the sample this step rings (data-part in the sample). */
    part: string;
    /** This step belongs to a beta part of the app (Brand inside Growth). */
    beta?: boolean;
    /**
     * Where the step's `ui` label is found when it is not in the app: a command
     * typed in the terminal, or a menu of the assistant itself (common: journey.inTerminal,
     * journey.inAssistant). Without it, the label is "In the app".
     */
    where?: "terminal" | "assistant";
}

export interface AppModel {
    id: AppId;
    /** The page's address: /apps/<slug>. */
    slug: string;
    /** "platform" pages describe the workspace itself rather than one tool. */
    kind: "app" | "platform";
    group: GroupId;
    /** A lucide name, "mark:<name>" or "brand:<name>" (see samples/icons.ts). */
    icon: string;
    /** The whole app is behind the Beta apps switch. */
    beta?: boolean;
    /** A part of the app is behind the Beta apps switch (catalogue: apps.<id>.betaPart). */
    betaPart?: boolean;
    /** Where "Open in your workspace" goes, on the app's origin; null when the page has no such link. */
    deeplink: string | null;
    steps: StepModel[];
    /**
     * Apps that hand work to this one (catalogue: apps.<id>.from.<appId>).
     * Empty: the catalogue has apps.<id>.fromNone, the line to show instead.
     */
    from: AppId[];
    /**
     * Apps (or the Docs page) this one hands work to (catalogue: apps.<id>.to.<id>).
     * Empty: the catalogue has apps.<id>.toNone, the line to show instead.
     */
    to: (AppId | "docs")[];
    /** How many of each list the page shows (catalogue: apps.<id>.outputs.<n>, .proof.<n>, .limits.<n>). */
    counts: { outputs: number; proof: number; limits: number };
    /** One icon per output, in order (same naming as `icon`); as many as counts.outputs. */
    outputIcons: string[];
    /** The page has a caveat line (catalogue: apps.<id>.caveat). */
    caveat?: boolean;
}

export interface JobStop {
    app: AppId;
    /** The app's journey step shown at this stop. */
    step: number;
    /** The stop has a note (catalogue: jobs.<id>.stops.<n>.note). */
    note?: boolean;
    /** The stop hands over from the previous app (catalogue: jobs.<id>.stops.<n>.handoff). */
    handoff?: boolean;
}

export interface JobModel {
    id: JobId;
    /** The line's colour: a design-token name. */
    hue: string;
    stops: JobStop[];
    /** Some stops are in a beta part of an app. */
    beta?: boolean;
}

export const GROUPS: GroupId[] = ["know", "decide", "grow", "platform"];

export const APPS: AppModel[] = [
    {
        id: "chat",
        slug: "chat",
        kind: "app",
        group: "know",
        icon: "zap",
        deeplink: "/employer/documents?feature=chat",
        steps: [
            { part: "sources" },
            { part: "composer" },
            { part: "trace" },
            { part: "citation" },
            { part: "actions" },
        ],
        from: ["knowledge", "mindmap", "extract"],
        to: ["knowledge", "sharing"],
        counts: { outputs: 3, proof: 4, limits: 2 },
        outputIcons: ["quote", "bookmark", "share-2"],
    },
    {
        id: "knowledge",
        slug: "knowledge",
        kind: "app",
        group: "know",
        icon: "folder",
        deeplink: "/employer/documents?feature=knowledge",
        steps: [
            { part: "add" },
            { part: "queue" },
            { part: "browse" },
            { part: "viewer" },
            { part: "sync" },
        ],
        from: ["assistants", "mindmap", "proposals"],
        to: ["chat", "extract", "scenarios"],
        counts: { outputs: 3, proof: 4, limits: 4 },
        outputIcons: ["folder-open", "audio-lines", "refresh-cw"],
    },
    {
        id: "mindmap",
        slug: "mindmap",
        kind: "app",
        group: "know",
        icon: "network",
        // Add knowledge, open on its Mindmap tab (the workspace reads ?add=1&tab=).
        deeplink: "/employer/documents?add=1&tab=mindmap",
        steps: [
            { part: "generate" },
            { part: "steps" },
            { part: "expand" },
            { part: "theme" },
            { part: "publish" },
        ],
        from: ["assistants"],
        to: ["knowledge", "chat"],
        counts: { outputs: 3, proof: 4, limits: 1 },
        outputIcons: ["file-image", "braces", "bookmark"],
    },
    {
        id: "extract",
        slug: "extract",
        kind: "app",
        group: "decide",
        icon: "table-2",
        deeplink: "/employer/documents?feature=extract",
        steps: [
            { part: "documents" },
            { part: "fields" },
            { part: "run" },
            { part: "evidence" },
            { part: "export" },
        ],
        from: ["knowledge"],
        to: ["chat", "sharing"],
        counts: { outputs: 3, proof: 4, limits: 2 },
        outputIcons: ["table-2", "file-spreadsheet", "zap"],
    },
    {
        id: "scenarios",
        slug: "scenarios",
        kind: "app",
        group: "decide",
        icon: "waypoints",
        deeplink: "/employer/documents?feature=scenarios",
        steps: [
            { part: "situation" },
            { part: "seats" },
            { part: "size" },
            { part: "room" },
            { part: "report" },
        ],
        from: ["knowledge", "growth"],
        to: ["sharing"],
        counts: { outputs: 3, proof: 4, limits: 2 },
        outputIcons: ["scroll-text", "users-round", "message-square"],
        caveat: true,
    },
    {
        id: "meetings",
        slug: "meetings",
        kind: "app",
        group: "decide",
        icon: "users",
        deeplink: "/employer/documents?feature=meetings",
        steps: [
            { part: "workflow" },
            { part: "objective" },
            { part: "room" },
            { part: "floor" },
            { part: "minutes" },
        ],
        from: ["chat"],
        to: [],
        counts: { outputs: 3, proof: 4, limits: 3 },
        outputIcons: ["clipboard-check", "messages-square", "brand:slack"],
    },
    {
        id: "proposals",
        slug: "proposals",
        kind: "app",
        group: "grow",
        icon: "pen-line",
        deeplink: "/employer/documents?feature=proposals",
        steps: [
            { part: "profile" },
            { part: "funders" },
            { part: "checklist" },
            { part: "draft" },
            { part: "review" },
            { part: "export" },
        ],
        from: ["knowledge"],
        to: ["knowledge", "investors"],
        counts: { outputs: 3, proof: 4, limits: 2 },
        outputIcons: ["list-checks", "file-check", "library"],
    },
    {
        id: "investors",
        slug: "investor-relations",
        kind: "app",
        group: "grow",
        icon: "hand-coins",
        deeplink: "/employer/documents?feature=investors",
        steps: [
            { part: "focus" },
            { part: "funds" },
            { part: "intro" },
            { part: "save" },
            { part: "starters" },
        ],
        from: ["knowledge"],
        to: ["chat", "knowledge"],
        counts: { outputs: 3, proof: 3, limits: 1 },
        outputIcons: ["list", "mail", "presentation"],
    },
    {
        id: "growth",
        slug: "growth",
        kind: "app",
        group: "grow",
        icon: "mark:growth",
        betaPart: true,
        deeplink: "/employer/documents?feature=growth",
        steps: [
            { part: "segment" },
            { part: "companies" },
            { part: "deals" },
            { part: "compose", beta: true },
            { part: "claims", beta: true },
            { part: "publish", beta: true },
        ],
        from: ["knowledge"],
        to: ["knowledge", "scenarios"],
        counts: { outputs: 3, proof: 4, limits: 3 },
        outputIcons: ["building-2", "kanban", "megaphone"],
    },
    {
        id: "vantage",
        slug: "vantage",
        kind: "app",
        group: "grow",
        icon: "mark:vantage",
        beta: true,
        deeplink: "/employer/documents?feature=vantage",
        steps: [
            { part: "evidence" },
            { part: "draft" },
            { part: "ready" },
            { part: "decision" },
            { part: "checkin" },
        ],
        from: [],
        to: [],
        counts: { outputs: 3, proof: 4, limits: 2 },
        outputIcons: ["calendar-check", "target", "send"],
    },
    {
        id: "sharing",
        slug: "sharing",
        kind: "platform",
        group: "platform",
        icon: "users-round",
        deeplink: "/employer/documents?feature=team",
        steps: [{ part: "private" }, { part: "share" }, { part: "public" }, { part: "invite" }],
        from: [],
        to: ["knowledge", "chat"],
        counts: { outputs: 3, proof: 4, limits: 1 },
        outputIcons: ["lock", "link", "history"],
    },
    {
        id: "models",
        slug: "models",
        kind: "platform",
        group: "platform",
        icon: "chart-column",
        deeplink: "/employer/documents?feature=usage",
        steps: [{ part: "keys" }, { part: "names" }, { part: "limits" }, { part: "usage" }],
        from: [],
        to: ["selfhost"],
        counts: { outputs: 3, proof: 3, limits: 2 },
        outputIcons: ["key-round", "gauge", "chart-column"],
    },
    {
        id: "assistants",
        slug: "assistants",
        kind: "platform",
        group: "platform",
        icon: "plug",
        deeplink: null,
        steps: [
            { part: "url" },
            { part: "client", where: "assistant" },
            { part: "signin" },
            { part: "tools" },
        ],
        from: [],
        to: ["knowledge", "mindmap"],
        counts: { outputs: 3, proof: 3, limits: 2 },
        outputIcons: ["search", "save", "network"],
    },
    {
        id: "selfhost",
        slug: "self-hosting",
        kind: "platform",
        group: "platform",
        icon: "server",
        deeplink: null,
        steps: [
            { part: "install", where: "terminal" },
            { part: "setup", where: "terminal" },
            { part: "doctor", where: "terminal" },
            { part: "operate", where: "terminal" },
        ],
        from: [],
        to: ["models", "docs"],
        counts: { outputs: 3, proof: 3, limits: 2 },
        outputIcons: ["server", "archive", "shield-check"],
    },
];

export const JOBS: JobModel[] = [
    {
        id: "answer",
        hue: "accent",
        stops: [
            { app: "knowledge", step: 0, note: true },
            { app: "knowledge", step: 1 },
            { app: "chat", step: 1, handoff: true },
            { app: "chat", step: 3 },
            { app: "chat", step: 4 },
        ],
    },
    {
        id: "contracts",
        hue: "teal",
        stops: [
            { app: "knowledge", step: 2, note: true },
            { app: "extract", step: 0, handoff: true },
            { app: "extract", step: 1 },
            { app: "extract", step: 3 },
            { app: "extract", step: 4 },
            { app: "chat", step: 1, handoff: true },
        ],
    },
    {
        id: "raise",
        hue: "magenta",
        stops: [
            { app: "investors", step: 0 },
            { app: "investors", step: 1 },
            { app: "investors", step: 2 },
            { app: "chat", step: 3, handoff: true },
            { app: "investors", step: 3 },
            { app: "investors", step: 4 },
        ],
    },
    {
        id: "grant",
        hue: "ok",
        stops: [
            { app: "knowledge", step: 0, note: true },
            { app: "proposals", step: 0, handoff: true },
            { app: "proposals", step: 1 },
            { app: "proposals", step: 2 },
            { app: "proposals", step: 3 },
            { app: "proposals", step: 4 },
            { app: "proposals", step: 5 },
        ],
    },
    {
        id: "decide",
        hue: "warn",
        stops: [
            { app: "knowledge", step: 0, note: true },
            { app: "scenarios", step: 0, handoff: true },
            { app: "scenarios", step: 1 },
            { app: "scenarios", step: 3 },
            { app: "scenarios", step: 4 },
            { app: "meetings", step: 0, note: true },
            { app: "meetings", step: 3 },
            { app: "meetings", step: 4 },
        ],
    },
    {
        id: "map",
        hue: "info",
        stops: [
            { app: "mindmap", step: 0 },
            { app: "mindmap", step: 1 },
            { app: "mindmap", step: 2 },
            { app: "mindmap", step: 4 },
            { app: "chat", step: 3, handoff: true },
            { app: "assistants", step: 3, handoff: true },
        ],
    },
    {
        id: "buyers",
        hue: "danger",
        stops: [
            { app: "growth", step: 0 },
            { app: "growth", step: 1 },
            { app: "growth", step: 2 },
            { app: "growth", step: 3 },
            { app: "growth", step: 4 },
            { app: "growth", step: 5 },
        ],
    },
    {
        id: "week",
        hue: "ink",
        stops: [
            { app: "vantage", step: 0 },
            { app: "vantage", step: 1 },
            { app: "vantage", step: 2 },
            { app: "vantage", step: 3 },
            { app: "vantage", step: 4 },
        ],
        beta: true,
    },
    {
        id: "assistant",
        hue: "ink",
        stops: [
            { app: "assistants", step: 0 },
            { app: "assistants", step: 1 },
            { app: "assistants", step: 2 },
            { app: "assistants", step: 3 },
            { app: "knowledge", step: 2, handoff: true },
        ],
    },
    {
        id: "own",
        hue: "ink",
        stops: [
            { app: "selfhost", step: 0 },
            { app: "selfhost", step: 1 },
            { app: "selfhost", step: 2 },
            { app: "models", step: 0, handoff: true },
            { app: "models", step: 2 },
            { app: "sharing", step: 3 },
        ],
    },
];

/** The guide's groups, in reading order (catalogue: guides.groups.<id>). */
export const GUIDE_GROUPS: GuideGroupId[] = ["start", "configure", "operate"];

/** The guide's sections, in reading order (catalogue: guides.<id>.title). */
export const GUIDE_SECTIONS: { id: GuideSectionId; group: GuideGroupId }[] = [
    { id: "main", group: "start" },
    { id: "docker", group: "start" },
    { id: "production", group: "start" },
    { id: "local-dev", group: "start" },
    { id: "ai-providers", group: "configure" },
    { id: "storage", group: "configure" },
    { id: "auth", group: "configure" },
    { id: "workers", group: "configure" },
    { id: "processing", group: "configure" },
    { id: "connections", group: "configure" },
    { id: "capabilities", group: "configure" },
    { id: "operations", group: "operate" },
    { id: "vercel", group: "operate" },
];

/** The connections on the Knowledge page, in order (catalogue: connectors.items.<n>). */
export const CONNECTORS: { icon: string }[] = [
    { icon: "brand:drive" },
    { icon: "brand:gmail" },
    { icon: "brand:notion" },
    { icon: "brand:onedrive" },
    { icon: "brand:outlook" },
    { icon: "brand:obsidian" },
    { icon: "sparkles" },
    { icon: "terminal" },
];

/** How many kinds of file the "what goes in" list names (catalogue: connectors.fileTypes.<n>). */
export const FILE_TYPE_COUNT = 6;

/**
 * The pricing page's columns, in order (catalogue: pricing.plans.<id>, with
 * .points.<n> as many as `points`). `cta` says where the column's button goes:
 * sign-up on the app's origin, the deployment guide, or the repository.
 */
export const PLANS: {
    id: PlanId;
    featured?: boolean;
    points: number;
    cta: "signup" | "docs" | "github";
}[] = [
    { id: "hosted", points: 4, cta: "signup" },
    { id: "self", featured: true, points: 4, cta: "docs" },
    { id: "cloud", points: 2, cta: "github" },
];

/** What self-hosting costs, as a list (catalogue: pricing.costs.<n>). */
export const PRICING_COST_COUNT = 4;

/** The questions, in order, each with the pages that back its answer (catalogue: faq.items.<n>). */
export const FAQS: { cite: (AppId | "pricing")[] }[] = [
    { cite: ["chat", "knowledge"] },
    { cite: ["chat", "assistants"] },
    { cite: ["knowledge"] },
    { cite: ["pricing", "selfhost"] },
    { cite: ["selfhost", "sharing"] },
    { cite: ["models"] },
    { cite: ["growth", "vantage"] },
];

/**
 * What's new, in the order CHANGELOG.md's Unreleased section lists them, each
 * entry with the app it belongs to (catalogue: changelog.items.<n>).
 */
/** Newest first, by the date each entry entered CHANGELOG.md. */
export const CHANGELOG: { app: AppId }[] = [
    { app: "selfhost" },
    { app: "knowledge" },
    { app: "proposals" },
    { app: "meetings" },
    { app: "chat" },
    { app: "chat" },
];

export function app(id: AppId): AppModel {
    const found = APPS.find(a => a.id === id);
    if (!found) throw new Error("Unknown app " + id);
    return found;
}

export function appBySlug(slug: string): AppModel | undefined {
    return APPS.find(a => a.slug === slug);
}

export function job(id: JobId): JobModel {
    const found = JOBS.find(j => j.id === id);
    if (!found) throw new Error("Unknown job " + id);
    return found;
}

/** The jobs that pass through an app, in the order they are listed. */
export function jobsThrough(id: AppId): JobModel[] {
    return JOBS.filter(j => j.stops.some(s => s.app === id));
}

export function appsIn(group: GroupId): AppModel[] {
    return APPS.filter(a => a.group === group);
}
