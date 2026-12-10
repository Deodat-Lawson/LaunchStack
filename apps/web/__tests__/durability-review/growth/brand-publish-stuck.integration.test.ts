/**
 * Growth review — Brand publishing after the claim (G6, G7, G8).
 *
 * The real claim/publish/due-check in pipelines/src/marketing/posts.ts against
 * the reviewer's database. The X adapter runs for real with `fetch` stubbed
 * (no request leaves the process; the bearer token is a dummy string).
 */
import { and, eq } from "drizzle-orm";

import {
    BrandPostError,
    createBrandPosts,
    deleteBrandPost,
    getBrandPost,
    publishBrandPost,
    publishDueBrandPosts,
    updateBrandPost,
} from "@launchstack/pipelines/marketing/posts";
import { brandPosts } from "@launchstack/pipelines/schema";
import type { PublishResult } from "@launchstack/tools/social-publish";

import { describeReviewDb, newCompany, openReviewDb, type ReviewDb } from "./reviewDb";

const ok: PublishResult = {
    success: true,
    platform: "bluesky",
    postId: "at://did:plc:review/app.bsky.feed.post/1",
    postUrl: "https://bsky.app/profile/review/post/1",
};

describeReviewDb("Growth review: Brand publishing after the claim", () => {
    jest.setTimeout(60_000);
    let h: ReviewDb;
    let companyId: bigint;

    beforeAll(async () => {
        h = openReviewDb();
        companyId = await newCompany(h.db, "Brand stuck");
        // A database that refuses the write which records "published" for
        // marked posts: the network said yes, then the row could not be saved.
        await h.client.unsafe(`
            CREATE OR REPLACE FUNCTION zz_review_growth_refuse_published() RETURNS trigger AS $$
            BEGIN
                IF NEW.status = 'published' AND NEW.body LIKE '%[db-down]%' THEN
                    RAISE EXCEPTION 'simulated: connection to database lost';
                END IF;
                RETURN NEW;
            END $$ LANGUAGE plpgsql;
            DROP TRIGGER IF EXISTS zz_review_growth_refuse_published ON pdr_ai_v2_brand_posts;
            CREATE TRIGGER zz_review_growth_refuse_published BEFORE UPDATE ON pdr_ai_v2_brand_posts
                FOR EACH ROW EXECUTE FUNCTION zz_review_growth_refuse_published();
        `);
    });

    afterAll(async () => {
        await h?.client.unsafe(`
            DROP TRIGGER IF EXISTS zz_review_growth_refuse_published ON pdr_ai_v2_brand_posts;
            DROP FUNCTION IF EXISTS zz_review_growth_refuse_published();
        `);
        await h?.close();
    });

    const soon = () => new Date(Date.now() + 30_000);
    const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);

    async function expect409(work: Promise<unknown>, message: string) {
        const err = await work.then(
            () => null,
            (e: unknown) => e
        );
        expect(err).toBeInstanceOf(BrandPostError);
        expect((err as BrandPostError).status).toBe(409);
        expect((err as BrandPostError).message).toBe(message);
    }

    it("G6a: a scheduler that dies after the claim leaves the post `publishing` forever, untouchable", async () => {
        const [post] = await createBrandPosts({
            companyId,
            userId: "user-1",
            platforms: ["bluesky"],
            body: "Our new single origin is out.",
            scheduledAt: soon(),
        });
        // The worker claims it, then is replaced mid-request (deploy, OOM): the
        // network call never settles from this process's point of view.
        const calls: string[] = [];
        void publishDueBrandPosts({
            companyId,
            now: later(1),
            publish: async p => {
                calls.push(p.id);
                return new Promise<PublishResult>(() => undefined);
            },
        });
        await new Promise(r => setTimeout(r, 200));
        expect(calls).toEqual([post!.id]);
        expect((await getBrandPost(post!.id, companyId))!.status).toBe("publishing");

        // The next process's scheduler, an hour on: nothing selects `publishing`.
        const next = await publishDueBrandPosts({
            companyId,
            now: later(60),
            publish: async () => ok,
        });
        expect(next).toEqual({ published: [], failed: [], skipped: 0 });

        // And the person cannot recover it from the calendar.
        await expect409(
            updateBrandPost(post!.id, companyId, { status: "cancelled" }),
            "This post is being published right now."
        );
        await expect409(
            deleteBrandPost(post!.id, companyId),
            "A published post stays on the calendar."
        );
        await expect409(
            publishBrandPost(post!.id, companyId, { publish: async () => ok }),
            "This post is being published right now."
        );
        // No claim timestamp a sweeper could use beyond updatedAt; nothing reads it.
        expect((await getBrandPost(post!.id, companyId))!.status).toBe("publishing");
    });

    it("G6b: the network accepted, the row write failed: stuck `publishing`, postId lost, rest of the batch abandoned", async () => {
        const [first] = await createBrandPosts({
            companyId,
            userId: "user-1",
            platforms: ["bluesky"],
            body: "Launch day [db-down]",
            scheduledAt: new Date(Date.now() + 10_000),
        });
        const [second] = await createBrandPosts({
            companyId,
            userId: "user-1",
            platforms: ["bluesky"],
            body: "Behind the scenes at the roastery",
            scheduledAt: soon(),
        });
        const sent: string[] = [];
        const thrown = await publishDueBrandPosts({
            companyId,
            now: later(2),
            publish: async p => {
                sent.push(p.body);
                return ok;
            },
        }).then(
            () => null,
            (e: unknown) => e as Error & { cause?: Error }
        );
        expect(thrown?.message).toMatch(/^Failed query: update "pdr_ai_v2_brand_posts"/);
        expect(thrown?.cause?.message).toBe("simulated: connection to database lost");
        // The first went out; the error escaped the loop before the second was tried.
        expect(sent).toEqual(["Launch day [db-down]"]);
        const stuck = (await getBrandPost(first!.id, companyId))!;
        expect(stuck.status).toBe("publishing");
        expect(stuck.postId).toBeNull(); // insights sync needs it (server/brand/sync.ts:84-85)
        expect((await getBrandPost(second!.id, companyId))!.status).toBe("scheduled");
    });

    it("G7: an ambiguous 5xx from X is retried without an idempotency key: the same text is POSTed again", async () => {
        const realFetch = global.fetch;
        const prevToken = process.env.TWITTER_BEARER_TOKEN;
        process.env.TWITTER_BEARER_TOKEN = "review-dummy-token";
        const tweets: string[] = [];
        global.fetch = jest.fn(async (url: string | URL | Request, init?: RequestInit) => {
            const href = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
            expect(href).toBe("https://api.twitter.com/2/tweets");
            tweets.push(typeof init?.body === "string" ? init.body : JSON.stringify(init?.body));
            // X created the tweet but the edge answered 503 (or a proxy timed out).
            return tweets.length === 1
                ? new Response("Service Unavailable", { status: 503 })
                : new Response(JSON.stringify({ data: { id: "1888" } }), { status: 201 });
        }) as typeof fetch;
        try {
            const [post] = await createBrandPosts({
                companyId,
                userId: "user-1",
                platforms: ["x"],
                body: "Fresh roast drops Friday.",
                scheduledAt: soon(),
            });
            const firstTry = await publishBrandPost(post!.id, companyId);
            expect(firstTry.status).toBe("scheduled"); // re-armed for +2 minutes
            expect(firstTry.attempts).toBe(1);
            const due = await publishDueBrandPosts({ companyId, now: later(3) });
            expect(due.published.map(p => p.id)).toEqual([post!.id]);
            expect(tweets).toHaveLength(2);
            expect(tweets[0]).toBe(tweets[1]);
        } finally {
            global.fetch = realFetch;
            if (prevToken === undefined) delete process.env.TWITTER_BEARER_TOKEN;
            else process.env.TWITTER_BEARER_TOKEN = prevToken;
        }
    });

    it("G8: an edit that read `scheduled` overwrites a claim made meanwhile, and the post goes out twice", async () => {
        const [post] = await createBrandPosts({
            companyId,
            userId: "user-1",
            platforms: ["bluesky"],
            body: "Original text",
            scheduledAt: soon(),
        });
        const id = post!.id;
        const pending: { edit?: Promise<unknown> } = {};
        // Scheduler 1's claim statement, verbatim, committed while the PATCH is
        // between its read and its write (the row lock only widens that window).
        await h.client.begin(async sql => {
            await sql`UPDATE pdr_ai_v2_brand_posts SET status = 'publishing', error = NULL
                      WHERE id = ${id} AND company_id = ${companyId.toString()}
                        AND status IN ('draft', 'scheduled', 'failed')`;
            pending.edit = updateBrandPost(id, companyId, { body: "Edited text" });
            // Wait until the edit's UPDATE is queued behind this transaction's lock.
            for (let i = 0; i < 50; i++) {
                const [row] = await h.client`
                    SELECT count(*)::int AS n FROM pg_stat_activity
                    WHERE wait_event_type = 'Lock' AND query ILIKE 'update "pdr_ai_v2_brand_posts"%'`;
                if ((row as { n: number }).n > 0) break;
                await new Promise(r => setTimeout(r, 20));
            }
        });
        // Scheduler 1 is now posting "Original text" ...
        await pending.edit;
        const afterEdit = (await getBrandPost(id, companyId))!;
        // ... but the edit put the row back to `scheduled`, still due.
        expect(afterEdit.status).toBe("scheduled");
        const sent: string[] = [];
        const due = await publishDueBrandPosts({
            companyId,
            now: later(1),
            publish: async p => {
                sent.push(p.body);
                return ok;
            },
        });
        expect(due.published.map(p => p.id)).toEqual([id]);
        expect(sent).toEqual(["Edited text"]); // a second post, while the first is in flight
        const [row] = await h.db
            .select({ status: brandPosts.status })
            .from(brandPosts)
            .where(and(eq(brandPosts.id, id), eq(brandPosts.companyId, companyId)));
        expect(row!.status).toBe("published");
    });
});
