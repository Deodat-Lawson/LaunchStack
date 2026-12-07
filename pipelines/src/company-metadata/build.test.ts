/**
 * The builder end to end over an in-memory workspace: a company deck, a
 * third-party research paper, and a test mindmap — the LaunchStack Dev case.
 * The model is scripted; the database is a map. What is checked is the
 * contract: other people's material never reaches extraction, edits survive
 * rebuilds, a person's override brings a source in, a deleted or rewritten
 * source takes its facts with it, and unchanged sources are not re-read.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CompanyMetadataJSON, CompanyProfileSourceRow, MetadataDiff } from "./types";

// ─── In-memory workspace ─────────────────────────────────────────────────────

interface Doc {
    id: number;
    companyId: bigint;
    title: string;
    folder: string;
    currentVersionId: number | null;
    creationKey: string | null;
    ocrMetadata: unknown;
    mimeType: string | null;
    indexed?: boolean;
    versionCreatedAt?: Date | null;
}

const store = vi.hoisted(() => ({
    docs: new Map<number, unknown>(),
    chunks: new Map<string, unknown[]>(),
    rows: new Map<number, Record<string, unknown>>(),
    profile: null as null | { metadata: unknown; buildStatus: string; builtAt: Date | null },
    history: [] as unknown[],
    /** Every chunk text load, as "document:version". */
    chunkLoads: [] as string[],
    /** True while a save holds the profile row lock. */
    locked: false,
    /** When set, marking a build fails with it. */
    markFails: null as Error | null,
}));

vi.mock("@launchstack/tools/company-context", () => ({ getCompanyIdentity: vi.fn() }));

vi.mock("./db", () => {
    const counted = (row: { override?: string | null; role?: string | null }) =>
        row.override ? row.override === "about_us" : row.role === "about_us";
    const docs = () => [...store.docs.values()] as Doc[];
    return {
        isCounted: counted,
        listDocumentSources: async () =>
            docs().map(d => ({
                id: d.id,
                title: d.title,
                folder: d.folder,
                currentVersionId: d.currentVersionId,
                source: store.rows.get(d.id) ?? null,
            })),
        listSourceStates: async (_c: bigint, documentId?: number) =>
            docs()
                .filter(d => documentId === undefined || d.id === documentId)
                .sort((a, b) => a.id - b.id)
                .map(d => ({
                    id: d.id,
                    currentVersionId: d.currentVersionId,
                    row: store.rows.get(d.id) ?? null,
                    chunkCount:
                        d.currentVersionId === null
                            ? 0
                            : (store.chunks.get(`${d.id}:${d.currentVersionId}`) ?? []).length,
                })),
        getWorkspaceDocument: async (_c: bigint, id: number) => store.docs.get(id) ?? null,
        loadVersionChunks: async (id: number, version: number) => {
            store.chunkLoads.push(`${id}:${version}`);
            return store.chunks.get(`${id}:${version}`) ?? [];
        },
        getSourceRow: async (_c: bigint, id: number) => store.rows.get(id) ?? null,
        upsertSourceRow: async (companyId: bigint, id: number, values: Record<string, unknown>) => {
            const row = {
                status: "pending",
                override: null,
                facts: null,
                factCount: 0,
                ...store.rows.get(id),
                ...values,
                companyId,
                documentId: BigInt(id),
            };
            store.rows.set(id, row);
            return row;
        },
        listCountedSources: async () =>
            [...store.rows.values()]
                .filter(r => store.docs.has(Number(r.documentId)) && r.facts !== null && counted(r))
                .map(r => ({ ...r, title: (store.docs.get(Number(r.documentId)) as Doc).title })),
        getProfileRow: async () => store.profile,
        BUILD_STUCK_MS: 15 * 60 * 1000,
        claimSources: async (companyId: bigint, ids: number[], now = new Date()) => {
            const mine: number[] = [];
            for (const id of ids) {
                const r = store.rows.get(id);
                const active =
                    r?.status === "pending" &&
                    r.readAt instanceof Date &&
                    now.getTime() - r.readAt.getTime() < 15 * 60 * 1000;
                if (active) continue;
                store.rows.set(id, {
                    override: null,
                    facts: null,
                    factCount: 0,
                    ...r,
                    companyId,
                    documentId: BigInt(id),
                    status: "pending",
                    readAt: now,
                });
                mine.push(id);
            }
            return mine;
        },
        countActiveClaims: async () =>
            [...store.rows.values()].filter(
                r =>
                    r.status === "pending" &&
                    r.readAt instanceof Date &&
                    Date.now() - r.readAt.getTime() < 15 * 60 * 1000
            ).length,
        startBuild: async () => {
            if (store.markFails) throw store.markFails;
            const at = new Date();
            store.profile = {
                metadata: store.profile?.metadata ?? null,
                builtAt: store.profile?.builtAt ?? null,
                buildStatus: "building",
            };
            return at;
        },
        startBuildIfIdle: async () => {
            if (store.markFails) throw store.markFails;
            if (store.profile?.buildStatus === "building") return null;
            store.profile = {
                metadata: store.profile?.metadata ?? null,
                builtAt: store.profile?.builtAt ?? null,
                buildStatus: "building",
            };
            return new Date();
        },
        finishBuild: async (_c: bigint, _at: Date, status: string) => {
            if (store.profile) store.profile = { ...store.profile, buildStatus: status };
        },
        setBuildStatus: async (_c: bigint, status: string) => {
            store.profile = {
                metadata: store.profile?.metadata ?? null,
                builtAt: store.profile?.builtAt ?? null,
                buildStatus: status,
            };
        },
        saveProfileLocked: async (
            _c: bigint,
            finish: (
                current: unknown,
                tx: unknown
            ) => Promise<{ metadata: unknown; diff: MetadataDiff } | null>
        ) => {
            store.locked = true;
            const result = await finish(store.profile?.metadata ?? null, "tx").finally(() => {
                store.locked = false;
            });
            if (!result) return null;
            store.profile = {
                buildStatus: store.profile?.buildStatus ?? "idle",
                metadata: result.metadata,
                builtAt: new Date(),
            };
            const d = result.diff;
            if (d.added.length + d.updated.length + d.deprecated.length) store.history.push(d);
            return result;
        },
    };
});

const { assembleProfile, readSource, rebuildProfile, recordOverride, refreshForDocument } =
    await import("./build");
const { applyFactEdit } = await import("./edit");
const { profileView } = await import("./views");

// ─── The workspace ───────────────────────────────────────────────────────────

const C = 50n;
const DECK =
    "Acme Robotics builds warehouse robots for mid-size grocers. Founded in 2019, we are headquartered in Baltimore, MD. Jane Doe is our CEO and co-founder; she previously ran logistics at a national grocery chain.";
const PAPER =
    "Dense X Retrieval: What Retrieval Granularity Should We Use? Tong Chen, University of Washington; Hongwei Wang, Tencent AI Lab. We provide a systemic study on how retrieval granularity impacts retrieval and downstream task performance across five open-domain question answering datasets.";

function doc(id: number, title: string, version: number, creationKey = "upload:x"): Doc {
    return {
        id,
        companyId: C,
        title,
        folder: "Unfiled",
        currentVersionId: version,
        creationKey,
        ocrMetadata: null,
        mimeType: "application/pdf",
    };
}

function chunk(id: number, text: string, title: string) {
    return { id, content: `${title}\n\n${text}`, page: 1, semanticType: "narrative" };
}

const say = (
    section: string,
    field: string,
    value: string,
    quote: string,
    subject: string | null = null
) => ({
    section,
    subject,
    field,
    value,
    quote,
    passage: 1,
    confidence: 0.95,
    visibility: "public",
    usage: "outreach_ok",
});

function factsFor(prompt: string) {
    const facts: unknown[] = [];
    if (prompt.includes("Acme Robotics builds")) {
        facts.push(
            say(
                "company",
                "name",
                "Acme Robotics",
                "Acme Robotics builds warehouse robots for mid-size grocers."
            ),
            say(
                "company",
                "headquarters",
                "Baltimore, MD",
                "we are headquartered in Baltimore, MD."
            ),
            say("people", "name", "Jane Doe", "Jane Doe is our CEO and co-founder", "Jane Doe"),
            say(
                "people",
                "role",
                "CEO and co-founder",
                "Jane Doe is our CEO and co-founder",
                "Jane Doe"
            )
        );
    }
    if (prompt.includes("serves grocers across Texas"))
        facts.push(
            say("markets", "geographies", "Texas", "Acme Robotics serves grocers across Texas.")
        );
    if (prompt.includes("Rewritten deck"))
        facts.push(
            say("company", "headquarters", "Austin, TX", "We moved our headquarters to Austin, TX.")
        );
    if (prompt.includes("Dense X Retrieval"))
        facts.push(
            say(
                "profile",
                "partners",
                "University of Washington",
                "Tong Chen, University of Washington"
            )
        );
    return { facts };
}

const calls: Array<{ schemaName: string; prompt: string; underLock?: boolean }> = [];
/** Milliseconds the next summary call waits — to make one build finish after another. */
const slowSummaries: number[] = [];
const generate = vi.fn(async (input: { prompt: string; schemaName?: string }) => {
    calls.push({
        schemaName: input.schemaName ?? "",
        prompt: input.prompt,
        underLock: store.locked,
    });
    if (input.schemaName === "company_profile_summary") {
        const wait = slowSummaries.shift();
        if (wait) await new Promise(r => setTimeout(r, wait));
    }
    if (input.schemaName === "source_role")
        return input.prompt.includes("Acme Robotics builds") ||
            input.prompt.includes("Rewritten deck") ||
            input.prompt.includes("serves grocers across Texas")
            ? {
                  role: "about_us",
                  reason: "Acme Robotics' own pitch deck.",
                  subject: "Acme Robotics",
              }
            : {
                  role: "third_party",
                  reason: "A research paper by authors at the University of Washington and Tencent AI Lab — not about Acme Robotics.",
                  subject: "retrieval granularity",
              };
    if (input.schemaName === "company_profile_facts") return factsFor(input.prompt);
    if (input.schemaName === "company_profile_summary")
        return {
            summary: "Acme Robotics builds warehouse robots.",
            summary_facts: [1],
            applicant_type: "for_profit",
            applicant_facts: [1],
            focus_areas: [{ value: "warehouse automation", facts: [1] }],
        };
    throw new Error(`unexpected call ${input.schemaName}`);
});

const ports = {
    generate: generate as never,
    modelId: "fake",
    identity: async () => ({ name: "Acme Robotics", known: [] }),
    now: () => new Date("2026-10-03T12:00:00Z"),
};

const metadata = () => store.profile?.metadata as CompanyMetadataJSON;
const row = (id: number) => store.rows.get(id) as unknown as CompanyProfileSourceRow;
const extractionPrompts = () =>
    calls.filter(c => c.schemaName === "company_profile_facts").map(c => c.prompt);

beforeEach(() => {
    store.docs.clear();
    store.chunks.clear();
    store.rows.clear();
    store.profile = null;
    store.history.length = 0;
    store.chunkLoads.length = 0;
    store.locked = false;
    store.markFails = null;
    calls.length = 0;
    slowSummaries.length = 0;
    store.docs.set(1, doc(1, "Acme deck.pdf", 11));
    store.chunks.set("1:11", [chunk(101, DECK, "Acme deck.pdf")]);
    store.docs.set(2, doc(2, "2312.06648v3.pdf", 21));
    store.chunks.set("2:21", [chunk(201, PAPER, "2312.06648v3.pdf")]);
    store.docs.set(3, doc(3, "Untitled mindmap", 31, "mindmap:9"));
    store.chunks.set("3:31", [chunk(301, "- Hi\n  - Test Example", "Untitled mindmap › Hi")]);
});

describe("rebuildProfile", () => {
    it("reads only the company's own sources for facts and says why the others were set aside", async () => {
        const result = await rebuildProfile(C, ports, { changedBy: "u1" });
        expect(result).toMatchObject({ sources: 3, failed: 0 });

        expect(row(1)).toMatchObject({ role: "about_us", roleBy: "model", status: "done" });
        expect(row(2)).toMatchObject({
            role: "third_party",
            roleBy: "model",
            facts: null,
            factCount: 0,
        });
        expect(row(2).reason).toContain("research paper");
        expect(row(3)).toMatchObject({ role: "no_content", roleBy: "rules", facts: null });

        // The paper never reached extraction; the mindmap never reached the model at all.
        expect(extractionPrompts()).toHaveLength(1);
        expect(extractionPrompts()[0]).toContain("Acme Robotics builds");
        expect(calls.some(c => c.prompt.includes("Test Example"))).toBe(false);

        const view = profileView(metadata());
        expect(view.facts.map(f => [f.label, f.value])).toEqual([
            ["Name", "Acme Robotics"],
            ["Headquarters", "Baltimore, MD"],
        ]);
        expect(view.people.map(p => p.name)).toEqual(["Jane Doe"]);
        expect(view.summary).toBe("Acme Robotics builds warehouse robots.");
        expect(view.applicantType).toBe("for_profit");
        expect(view.evidence.every(e => e.documentId === 1)).toBe(true);
        expect(store.profile?.buildStatus).toBe("idle");
    });

    it("does not re-read unchanged sources or rewrite an unchanged summary", async () => {
        await rebuildProfile(C, ports, { changedBy: "u1" });
        const before = calls.length;
        await rebuildProfile(C, ports, { changedBy: "u1" });
        expect(calls.length).toBe(before);
    });

    it("keeps a person's edit across a forced re-read", async () => {
        await rebuildProfile(C, ports, { changedBy: "u1" });
        const edited = structuredClone(metadata());
        applyFactEdit(edited, { path: "company.headquarters", value: "Remote-first" });
        store.profile = { ...store.profile!, metadata: edited };
        await rebuildProfile(C, ports, { changedBy: "u1", force: true });
        expect(metadata().company.headquarters).toMatchObject({
            value: "Remote-first",
            priority: "manual_override",
        });
    });
});

describe("a source read after ingestion", () => {
    it("keeps the profile building until its facts are in it", async () => {
        await rebuildProfile(C, ports, { changedBy: "u1" });
        store.docs.set(4, doc(4, "Acme one-pager.pdf", 41));
        store.chunks.set("4:41", [chunk(401, DECK, "Acme one-pager.pdf")]);
        const seen: string[] = [];
        const real = generate.getMockImplementation()!;
        generate.mockImplementationOnce(async input => {
            seen.push(store.profile?.buildStatus ?? "none");
            return real(input);
        });

        await refreshForDocument(C, 4, ports);

        expect(seen).toEqual(["building"]);
        expect(row(4).status).toBe("done");
        expect(store.profile?.buildStatus).toBe("idle");
    });

    it("inside a running build, leaves the status to that build", async () => {
        store.profile = { metadata: null, builtAt: null, buildStatus: "building" };
        await refreshForDocument(C, 1, ports);
        expect(store.profile.buildStatus).toBe("building");
    });

    it("a refresh that fails says so instead of staying building", async () => {
        await rebuildProfile(C, ports, { changedBy: "u1" });
        const broken = {
            ...ports,
            identity: () => Promise.reject(new Error("database gone")),
        };
        await expect(refreshForDocument(C, 1, broken)).rejects.toThrow("database gone");
        expect(store.profile?.buildStatus).toBe("failed");
    });
});

describe("a person's override and a changing workspace", () => {
    it("counting a set-aside source reads it for facts; setting it aside again removes them", async () => {
        await rebuildProfile(C, ports, { changedBy: "u1" });
        await recordOverride(C, 2, "about_us", "u1");
        await refreshForDocument(C, 2, ports);
        const paperPrompt = extractionPrompts().find(p => p.includes("Dense X Retrieval"));
        // The extractor is told a person vouched for it, so the paper's "we" is the organisation.
        expect(paperPrompt).toContain("marked this document as written by or about Acme Robotics");
        expect(profileView(metadata()).facts.map(f => f.label)).toContain("Partners");

        await recordOverride(C, 2, "set_aside", "u1");
        await refreshForDocument(C, 2, ports);
        expect(profileView(metadata()).facts.map(f => f.label)).not.toContain("Partners");
    });

    it("a deleted source takes its facts with it", async () => {
        await rebuildProfile(C, ports, { changedBy: "u1" });
        store.docs.delete(1);
        store.rows.delete(1); // the FK cascade
        await assembleProfile(C, ports, { changedBy: "system" });
        const view = profileView(metadata());
        expect(view.facts).toEqual([]);
        expect(view.people).toEqual([]);
    });

    it("a new version is re-read, and what it no longer says goes", async () => {
        await rebuildProfile(C, ports, { changedBy: "u1" });
        store.docs.set(1, doc(1, "Acme deck.pdf", 12));
        store.chunks.set("1:12", [
            chunk(
                102,
                "Rewritten deck. Acme Robotics builds warehouse robots. We moved our headquarters to Austin, TX. Our robots now serve regional grocers in Texas and Oklahoma.",
                "Acme deck.pdf"
            ),
        ]);
        await readSource(C, 1, ports);
        expect(row(1).versionId).toBe(12n);
        await assembleProfile(C, ports, { changedBy: "system" });
        expect(metadata().company.headquarters?.value).toBe("Austin, TX");
        expect(metadata().people).toEqual([]);
    });
});

describe("builds that overlap, and the first event after upgrading", () => {
    const SITE =
        "Acme Robotics serves grocers across Texas. Our team answers support questions within one business day, and our robots ship with a two-year warranty.";

    it("a slow reassembly that drafted before an upload landed still saves the upload's facts", async () => {
        await rebuildProfile(C, ports, { changedBy: "u1" });
        // Force the next reassembly to write a summary, and make that call slow.
        store.profile!.metadata = {
            ...(store.profile!.metadata as CompanyMetadataJSON),
            provenance: { ...metadata().provenance, facts_hash: "stale" },
        };
        slowSummaries.push(40);
        const slow = assembleProfile(C, ports, { changedBy: "delete" }); // drafts now, saves last
        await new Promise(r => setTimeout(r, 5));
        store.docs.set(4, doc(4, "Acme site.md", 41));
        store.chunks.set("4:41", [chunk(401, SITE, "Acme site.md")]);
        await refreshForDocument(C, 4, ports); // reads the new source and saves first
        await slow;
        const m = metadata();
        expect(m.company.headquarters?.value).toBe("Baltimore, MD");
        expect(m.markets.geographies?.map(f => f.value)).toEqual(["Texas"]);
    });

    it("the first upload after upgrading reads every source, so the profile does not collapse to one document", async () => {
        store.docs.set(4, doc(4, "Acme site.md", 41));
        store.chunks.set("4:41", [chunk(401, SITE, "Acme site.md")]);
        // A profile from before this builder: built, no source rows.
        store.profile = {
            buildStatus: "idle",
            builtAt: new Date("2026-09-01"),
            metadata: {
                schema_version: "1.0.0",
                company_id: "50",
                updated_at: "",
                company: {},
                people: [],
                services: [],
                markets: {},
                projects: [],
                policies: {},
                legal: [],
                provenance: {
                    total_documents_processed: 3,
                    extraction_model: "",
                    extraction_version: "1.0.0",
                },
            },
        };
        await refreshForDocument(C, 4, ports);
        expect(extractionPrompts().some(p => p.includes("Acme Robotics builds"))).toBe(true);
        expect(metadata().company.headquarters?.value).toBe("Baltimore, MD");
        expect(metadata().markets.geographies?.map(f => f.value)).toEqual(["Texas"]);
        expect(row(2).role).toBe("third_party");
    });
});

describe("catching up a workspace that was never read", () => {
    const legacy = () => ({
        buildStatus: "idle",
        builtAt: new Date("2026-09-01"),
        metadata: {
            schema_version: "1.0.0",
            company_id: "50",
            updated_at: "",
            company: { headquarters: { value: "Old HQ" } },
            people: [],
            services: [],
            markets: {},
            projects: [],
            policies: {},
            legal: [],
            provenance: {
                total_documents_processed: 30,
                extraction_model: "",
                extraction_version: "1.0.0",
            },
        },
    });
    const addNotes = (n: number) => {
        for (let i = 0; i < n; i++) {
            const id = 100 + i;
            store.docs.set(id, doc(id, `Note ${i}.md`, 1000 + i));
            store.chunks.set(`${id}:${1000 + i}`, [
                chunk(
                    id * 10,
                    `Acme Robotics builds warehouse robots for mid-size grocers. Founded in 2019, we are headquartered in Baltimore, MD. Note ${i} of our planning notes for the quarter.`,
                    `Note ${i}.md`
                ),
            ]);
        }
    };

    it("reads a bounded number per event and keeps the old profile until everything is read", async () => {
        addNotes(20); // 23 documents, none read
        store.profile = legacy();
        await refreshForDocument(C, 100, ports);
        const roles = calls.filter(c => c.schemaName === "source_role").length;
        expect(roles).toBeLessThanOrEqual(13); // its own document + 12
        // Not everything is read: the profile is left as it was, not shrunk to what was.
        expect((store.profile?.metadata as { schema_version: string }).schema_version).toBe(
            "1.0.0"
        );

        await refreshForDocument(C, 101, ports); // the next event finishes the catch-up and assembles
        expect(metadata().schema_version).toBe("1.1.0");
        expect(metadata().company.headquarters?.value).toBe("Baltimore, MD");
    });

    it("two events at once never read the same source twice", async () => {
        addNotes(6); // 9 documents
        store.profile = legacy();
        await Promise.all([refreshForDocument(C, 100, ports), refreshForDocument(C, 101, ports)]);
        const sorted = calls
            .filter(c => c.schemaName === "source_role")
            .map(c => /DOCUMENT: "([^"]+)"/.exec(c.prompt)?.[1]);
        // Each event reads its own upload; the rest are read once between them.
        expect(sorted.length).toBeLessThanOrEqual(9 + 2);
        const counts = new Map<string, number>();
        for (const t of sorted) counts.set(t!, (counts.get(t!) ?? 0) + 1);
        for (const [title, n] of counts) if (!/^Note [01]\.md$/.test(title)) expect(n).toBe(1);
    });
});

describe("a read that fails outright", () => {
    it("keeps the source's last facts until a Rebuild reads it again", async () => {
        await rebuildProfile(C, ports, { changedBy: "u1" });
        store.docs.set(1, doc(1, "Acme deck.pdf", 12));
        store.chunks.set("1:12", [chunk(103, `${DECK} Updated for October.`, "Acme deck.pdf")]);
        generate.mockImplementationOnce(async input => {
            calls.push({ schemaName: input.schemaName ?? "", prompt: input.prompt });
            return { role: "about_us", reason: "Acme Robotics' own pitch deck.", subject: "Acme" };
        });
        generate.mockImplementationOnce(async () => {
            throw new Error("provider down");
        });
        await refreshForDocument(C, 1, ports);
        expect(row(1)).toMatchObject({ status: "failed", versionId: 12n });
        expect(metadata().company.headquarters?.value).toBe("Baltimore, MD");
    });
});

describe("a file still being ingested", () => {
    it("waits as pending instead of being filed as empty, and is read once it has text", async () => {
        await rebuildProfile(C, ports, { changedBy: "u1" });
        store.docs.set(5, {
            ...doc(5, "Deck v2.pdf", 51),
            indexed: false,
            versionCreatedAt: new Date("2026-10-03T11:59:00Z"),
        } as Doc);
        await refreshForDocument(C, 5, ports);
        expect(row(5)).toMatchObject({ status: "pending", role: null, versionId: 51n });
        expect(row(5).reason).toContain("Still being processed");
        // The profile was still assembled from everything else.
        expect(metadata().company.headquarters?.value).toBe("Baltimore, MD");

        store.docs.set(5, { ...doc(5, "Deck v2.pdf", 51), indexed: true } as Doc);
        store.chunks.set("5:51", [chunk(501, DECK, "Deck v2.pdf")]);
        await refreshForDocument(C, 5, ports);
        expect(row(5)).toMatchObject({ status: "done", role: "about_us" });
    });

    it("is filed as having no text once ingestion has had its time", async () => {
        store.docs.set(5, {
            ...doc(5, "Broken.pdf", 51),
            indexed: false,
            versionCreatedAt: new Date("2026-10-03T10:00:00Z"),
        } as Doc);
        await refreshForDocument(C, 5, ports);
        expect(row(5)).toMatchObject({ status: "done", role: "no_content" });
    });
});

const REWRITTEN_DECK =
    "Rewritten deck. Acme Robotics builds warehouse robots. We moved our headquarters to Austin, TX. Our robots now serve regional grocers in Texas and Oklahoma.";

describe("only a source that changed is loaded and read", () => {
    const rebuilt = async (options: { force?: boolean } = {}) => {
        store.chunkLoads.length = 0;
        return rebuildProfile(C, ports, { changedBy: "u1", ...options });
    };

    it("a Rebuild with nothing changed loads no text and calls no model", async () => {
        await rebuildProfile(C, ports, { changedBy: "u1" });
        const before = calls.length;
        const rows = [1, 2, 3].map(id => structuredClone(row(id)));
        const result = await rebuilt();
        expect(store.chunkLoads).toEqual([]);
        expect(calls.length).toBe(before);
        expect(result).toMatchObject({ sources: 3, failed: 0 });
        expect([1, 2, 3].map(row)).toEqual(rows);
        expect(store.profile?.buildStatus).toBe("idle");
    });

    it("a refresh for a source already read loads no text, and readSource hands back its row", async () => {
        await rebuildProfile(C, ports, { changedBy: "u1" });
        store.chunkLoads.length = 0;
        const before = calls.length;
        await refreshForDocument(C, 1, ports);
        expect(await readSource(C, 1, ports)).toEqual(row(1));
        expect(store.chunkLoads).toEqual([]);
        expect(calls.length).toBe(before);
        expect(await readSource(C, 99, ports)).toBeNull();
    });

    it("a Rebuild reads a source whose version changed — and only that one", async () => {
        await rebuildProfile(C, ports, { changedBy: "u1" });
        store.docs.set(1, doc(1, "Acme deck.pdf", 12));
        store.chunks.set("1:12", [chunk(102, REWRITTEN_DECK, "Acme deck.pdf")]);
        await rebuilt();
        expect(store.chunkLoads).toEqual(["1:12"]);
        expect(row(1)).toMatchObject({ versionId: 12n, status: "done" });
        expect(metadata().company.headquarters?.value).toBe("Austin, TX");
    });

    it("a Rebuild reads a source again when its version has more chunks than were read", async () => {
        await rebuildProfile(C, ports, { changedBy: "u1" });
        store.chunks.set("2:21", [
            ...store.chunks.get("2:21")!,
            chunk(202, `${PAPER} Appendix: further results.`, "2312.06648v3.pdf"),
        ]);
        await rebuilt();
        expect(store.chunkLoads).toEqual(["2:21"]);
        expect(row(2).passages?.total).toBe(2);
    });

    it("a Rebuild retries a source whose read failed, and counts it while it fails", async () => {
        generate.mockImplementationOnce(async input => {
            calls.push({ schemaName: input.schemaName ?? "", prompt: input.prompt });
            throw new Error("provider down");
        });
        const first = await rebuildProfile(C, ports, { changedBy: "u1" });
        expect(first.failed).toBe(1);
        const failed = [1, 2, 3].find(id => row(id).status === "failed")!;
        const second = await rebuilt();
        expect(second.failed).toBe(0);
        expect(store.chunkLoads).toEqual([
            `${failed}:${(store.docs.get(failed) as Doc).currentVersionId}`,
        ]);
        expect(row(failed).status).toBe("done");
    });

    it("a source a person counts is read for facts by the next Rebuild", async () => {
        await rebuildProfile(C, ports, { changedBy: "u1" });
        await recordOverride(C, 2, "about_us", "u1");
        await rebuilt();
        expect(store.chunkLoads).toEqual(["2:21"]);
        expect(extractionPrompts().some(p => p.includes("Dense X Retrieval"))).toBe(true);
        expect(row(2).facts).not.toBeNull();
    });

    it("a forced Rebuild loads and reads every source", async () => {
        await rebuildProfile(C, ports, { changedBy: "u1" });
        const roles = calls.filter(c => c.schemaName === "source_role").length;
        await rebuilt({ force: true });
        expect([...store.chunkLoads].sort()).toEqual(["1:11", "2:21", "3:31"]);
        expect(calls.filter(c => c.schemaName === "source_role").length).toBeGreaterThan(roles);
    });
});

describe("the summary and the row lock", () => {
    const summaries = () => calls.filter(c => c.schemaName === "company_profile_summary");

    it("is written outside the lock, rewritten only when the facts change, and kept otherwise", async () => {
        await rebuildProfile(C, ports, { changedBy: "u1" });
        expect(summaries()).toHaveLength(1);
        const hash = metadata().provenance.facts_hash;

        await refreshForDocument(C, 1, ports); // nothing changed: the summary is kept
        expect(summaries()).toHaveLength(1);
        expect(metadata().provenance.facts_hash).toBe(hash);
        expect(metadata().profile?.summary?.value).toBe("Acme Robotics builds warehouse robots.");

        store.docs.set(1, doc(1, "Acme deck.pdf", 12));
        store.chunks.set("1:12", [chunk(102, REWRITTEN_DECK, "Acme deck.pdf")]);
        await refreshForDocument(C, 1, ports); // the facts changed: rewritten
        expect(summaries()).toHaveLength(2);
        expect(metadata().provenance.facts_hash).not.toBe(hash);
        expect(calls.some(c => c.underLock)).toBe(false);
        expect(store.profile?.buildStatus).toBe("idle");
    });

    it("keeps a person's edit to the summary when nothing else changed", async () => {
        await rebuildProfile(C, ports, { changedBy: "u1" });
        const edited = structuredClone(metadata());
        applyFactEdit(edited, { path: "profile.summary", value: "We build robots." });
        store.profile = { ...store.profile!, metadata: edited };
        await rebuildProfile(C, ports, { changedBy: "u1" });
        expect(metadata().profile?.summary).toMatchObject({
            value: "We build robots.",
            priority: "manual_override",
        });
        expect(summaries()).toHaveLength(1);
    });
});

describe("a build that cannot start or cannot read who the organisation is", () => {
    it("a Rebuild whose identity read fails is marked failed and reads nothing", async () => {
        const broken = { ...ports, identity: () => Promise.reject(new Error("database gone")) };
        await expect(rebuildProfile(C, broken, { changedBy: "u1" })).rejects.toThrow(
            "database gone"
        );
        expect(store.profile?.buildStatus).toBe("failed");
        expect(store.chunkLoads).toEqual([]);
        expect(store.rows.size).toBe(0);
    });

    it("a refresh that cannot mark the build reports that, not the identity read failing too", async () => {
        store.markFails = new Error("status write failed");
        const broken = { ...ports, identity: () => Promise.reject(new Error("database gone")) };
        await expect(refreshForDocument(C, 1, broken)).rejects.toThrow("status write failed");
        await expect(rebuildProfile(C, broken, { changedBy: "u1" })).rejects.toThrow(
            "status write failed"
        );
        expect(store.rows.size).toBe(0);
        expect(store.profile).toBeNull();
    });
});
