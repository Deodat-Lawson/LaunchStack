/**
 * Growth review — Brand publishing after the claim (G6, G7, G8), kept as
 * regression tests: the review's assertions of the old behaviour, inverted.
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
    hasDueBrandPosts,
    publishBrandPost,
    publishDueBrandPosts,
    STALE_CLAIM_MINUTES,
    UNCONFIRMED_PUBLISH_ERROR,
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

    it("G6a: a claim whose process died is swept to failed, and the person can act on it again", async () => {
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

        // While the claim is young it is left alone: the publish may still finish.
        const early = await publishDueBrandPosts({
            companyId,
            now: later(1 + STALE_CLAIM_MINUTES - 1),
            publish: async () => ok,
        });
        expect(early.swept).toEqual([]);
        expect((await getBrandPost(post!.id, companyId))!.status).toBe("publishing");
        await expect409(
            updateBrandPost(post!.id, companyId, { status: "cancelled" }),
            "This post is being published right now."
        );

        // The page load's check notices the abandoned claim ...
        expect(await hasDueBrandPosts(companyId, later(60))).toBe(true);
        // ... and the next scheduler run, an hour on, releases it as failed,
        // never back to scheduled: it may have gone out.
        const sent: string[] = [];
        const next = await publishDueBrandPosts({
            companyId,
            now: later(60),
            publish: async p => {
                sent.push(p.id);
                return ok;
            },
        });
        expect(next.swept.map(p => p.id)).toEqual([post!.id]);
        expect(next.published).toEqual([]);
        expect(sent).toEqual([]);
        const swept = (await getBrandPost(post!.id, companyId))!;
        expect(swept.status).toBe("failed");
        expect(swept.error).toBe(UNCONFIRMED_PUBLISH_ERROR);
        expect(swept.error).toMatch(/may have gone out/);

        // And the person can recover it from the calendar.
        const cancelled = await updateBrandPost(post!.id, companyId, { status: "cancelled" });
        expect(cancelled.status).toBe("cancelled");
        await deleteBrandPost(post!.id, companyId);
        expect(await getBrandPost(post!.id, companyId)).toBeNull();
    });

    it("G6b: the network accepted, the row write failed: the batch carries on and the claim is swept later", async () => {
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
        const result = await publishDueBrandPosts({
            companyId,
            now: later(2),
            publish: async p => {
                sent.push(p.body);
                return ok;
            },
        });
        // The error stayed with its post; the second was still tried.
        expect(sent).toEqual(["Launch day [db-down]", "Behind the scenes at the roastery"]);
        expect(result.errored.map(e => e.id)).toEqual([first!.id]);
        expect(result.errored[0]!.error).toMatch(/^Failed query: update "pdr_ai_v2_brand_posts"/);
        expect(result.published.map(p => p.id)).toEqual([second!.id]);
        expect((await getBrandPost(second!.id, companyId))!.status).toBe("published");
        expect((await getBrandPost(first!.id, companyId))!.status).toBe("publishing");

        // Once the claim is stale, the sweep marks it "may have gone out".
        const later2 = await publishDueBrandPosts({
            companyId,
            now: later(2 + STALE_CLAIM_MINUTES + 1),
            publish: async () => ok,
        });
        expect(later2.swept.map(p => p.id)).toEqual([first!.id]);
        const stuck = (await getBrandPost(first!.id, companyId))!;
        expect(stuck.status).toBe("failed");
        expect(stuck.error).toBe(UNCONFIRMED_PUBLISH_ERROR);
    });

    it("G7: an ambiguous 5xx from X is not retried: the post fails as 'may have gone out' and is sent once", async () => {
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
            expect(firstTry.status).toBe("failed"); // not re-armed
            expect(firstTry.attempts).toBe(1);
            expect(firstTry.error).toMatch(/X did not confirm the post, so it may have gone out/);
            const due = await publishDueBrandPosts({ companyId, now: later(3) });
            expect(due.published).toEqual([]);
            expect(tweets).toHaveLength(1);
        } finally {
            global.fetch = realFetch;
            if (prevToken === undefined) delete process.env.TWITTER_BEARER_TOKEN;
            else process.env.TWITTER_BEARER_TOKEN = prevToken;
        }
    });

    it("G8: an edit that read `scheduled` cannot overwrite a claim made meanwhile", async () => {
        const [post] = await createBrandPosts({
            companyId,
            userId: "user-1",
            platforms: ["bluesky"],
            body: "Original text",
            scheduledAt: soon(),
        });
        const id = post!.id;
        const pending: { edit?: Promise<unknown> } = {};
        // Scheduler 1's claim statement, committed while the PATCH is between
        // its read and its write (the row lock only widens that window).
        await h.client.begin(async sql => {
            await sql`UPDATE pdr_ai_v2_brand_posts SET status = 'publishing', error = NULL
                      WHERE id = ${id} AND company_id = ${companyId.toString()}
                        AND status IN ('draft', 'scheduled', 'failed')`;
            pending.edit = updateBrandPost(id, companyId, { body: "Edited text" });
            // Keep the rejection handled until it is awaited below.
            pending.edit.catch(() => undefined);
            // Wait until the edit's UPDATE is queued behind this transaction's lock.
            for (let i = 0; i < 50; i++) {
                const [row] = await h.client`
                    SELECT count(*)::int AS n FROM pg_stat_activity
                    WHERE wait_event_type = 'Lock' AND query ILIKE 'update "pdr_ai_v2_brand_posts"%'`;
                if ((row as { n: number }).n > 0) break;
                await new Promise(r => setTimeout(r, 20));
            }
        });
        // Scheduler 1 is now posting "Original text"; the edit is refused ...
        await expect409(pending.edit!, "This post is being published right now.");
        const afterEdit = (await getBrandPost(id, companyId))!;
        expect(afterEdit.status).toBe("publishing");
        expect(afterEdit.body).toBe("Original text");
        // ... so no second scheduler posts it again.
        const sent: string[] = [];
        const due = await publishDueBrandPosts({
            companyId,
            now: later(1),
            publish: async p => {
                sent.push(p.body);
                return ok;
            },
        });
        expect(due.published).toEqual([]);
        expect(sent).toEqual([]);
        const [row] = await h.db
            .select({ status: brandPosts.status })
            .from(brandPosts)
            .where(and(eq(brandPosts.id, id), eq(brandPosts.companyId, companyId)));
        expect(row!.status).toBe("publishing");
    });

    it("G8: a delete that read `scheduled` cannot remove a post claimed meanwhile", async () => {
        const [post] = await createBrandPosts({
            companyId,
            userId: "user-1",
            platforms: ["bluesky"],
            body: "Delete race",
            scheduledAt: soon(),
        });
        const id = post!.id;
        const pending: { del?: Promise<unknown> } = {};
        await h.client.begin(async sql => {
            await sql`UPDATE pdr_ai_v2_brand_posts SET status = 'publishing', error = NULL
                      WHERE id = ${id} AND company_id = ${companyId.toString()}
                        AND status IN ('draft', 'scheduled', 'failed')`;
            pending.del = deleteBrandPost(id, companyId);
            pending.del.catch(() => undefined);
            for (let i = 0; i < 50; i++) {
                const [row] = await h.client`
                    SELECT count(*)::int AS n FROM pg_stat_activity
                    WHERE wait_event_type = 'Lock' AND query ILIKE 'delete from "pdr_ai_v2_brand_posts"%'`;
                if ((row as { n: number }).n > 0) break;
                await new Promise(r => setTimeout(r, 20));
            }
        });
        await expect409(pending.del!, "A published post stays on the calendar.");
        expect((await getBrandPost(id, companyId))!.status).toBe("publishing");
    });
});
