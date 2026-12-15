# Manual Testing Guide (Dev)

Use this guide to **exhaustively manually test the website in development** after each PR. It covers all user-facing routes, auth flows, and major features so nothing is missed.

## Running the tests: two passes required

**Run the same test suite twice:**

1. **Run 1 — Local dev:** App and DB run on your machine (Next.js dev server + local or Docker DB).
2. **Run 2 — Docker:** Full stack runs via Docker Compose (app + DB + migrate, and optional services).

Use the **same checklist** (sections 1–5, and optionally 6) for both passes. This catches environment-specific issues (paths, env loading, build vs dev server, etc.).

---

## Run 1: Local dev setup

Before the first pass:

1. **Environment**
   - Copy `.env.example` to `.env` and fill required keys (see [README](../README.md) Quick Start).
   - Set `DATABASE_URL` for a local PostgreSQL (e.g. `localhost:5433` if using Docker for DB only).

2. **Database**

   ```bash
   pnpm --filter @launchstack/web db:migrate   # apply both migration sets
   DEV_SEED_PASSWORD=<8+ chars> pnpm --filter @launchstack/web db:seed   # optional: one workspace + four role accounts
   ```

3. **Run the worker** (required for document processing)
   - In a **separate terminal**, run the worker. It consumes the ingestion outbox; without it,
     uploads stay queued. Ingestion does not need Inngest.

   ```bash
   pnpm --filter @launchstack/worker dev
   ```

   Optional: `pnpm --filter @launchstack/web inngest:dev` (dashboard **http://localhost:8288**) for the
   Inngest-hosted background verticals (trend search, prospector, …).

4. **Run dev server**

   ```bash
   pnpm --filter @launchstack/web dev
   ```

   Open **http://localhost:3000**.

5. **Test accounts**
   - Have at least one **Owner** account (the first signup on a fresh instance).
   - Optionally have one **pending** member (joined through a join link with "Require admin
     approval" switched on) and one **Member** for the folder-access checks.

Complete sections 1–5 (and 6 if desired), then proceed to Run 2.

---

## Run 2: Docker setup

Before the second pass:

1. **Environment**
   - Use the same `.env` (or a copy) with keys valid for the Docker run (e.g. `DATABASE_URL` for the Compose `db` service).

2. **Start full stack**
   - Ensure `INNGEST_EVENT_KEY` (and optionally `INNGEST_SIGNING_KEY`) is set in `.env`.
   - The default profile already includes the worker (which processes uploads via the transactional outbox) and the Inngest dev server:

   ```bash
   docker compose --env-file .env up
   ```

   Wait until the stack is ready (migrate completes, app listens, worker healthy at **http://localhost:8020/healthz**). Open **http://localhost:3000**; Inngest dashboard at **http://localhost:8288**.

3. **Test accounts**
   - Reuse the same Owner/Member accounts (auth and app rows live in the same DB) or create fresh ones.

Run the **same checklist** (sections 1–5, and optionally 6) again. Note any differences from Run 1 (e.g. upload paths, API base URL, env-only features).

---

## 1. Public pages (Only needs to be tested if working on the main landing page)

| #   | Check               | Route                                | Expected                                |
| --- | ------------------- | ------------------------------------ | --------------------------------------- |
| 1.1 | Landing page loads  | `/`                                  |
| 1.2 | Sign up link        | Click “Start Free Trial” / `/signup` | Navigates to signup.                    |
| 1.3 | Sign in link        | Nav or `/signin`                     | Sign-in form (email + password).        |
| 1.4 | Contact             | `/contact`                           | Contact page loads.                     |
| 1.5 | About               | `/about`                             | About page loads.                       |
| 1.6 | Pricing             | `/pricing`                           | Pricing page loads.                     |
| 1.7 | Deployment (public) | `/deployment`                        | Deployment/setup guide loads (no auth). |

---

## 2. Authentication flows (Only needed if working on authentication)

### 2.1 Sign up and join

| #     | Check                  | Steps                                                                                                                                                                                                              | Expected                                                                                                                                                                                              |
| ----- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2.1.1 | New workspace          | Go to `/signup`, create an account, choose "Create a workspace", submit.                                                                                                                                           | Company created; the account is its **Owner**, active immediately; redirected to `/employer/documents`.                                                                                               |
| 2.1.2 | Join link              | As an Owner, Settings → People and access → Invitations → **Create invite link**. Open the `/join/…` URL in a fresh browser and create an account on that page.                                                    | No other screen: the person lands in the workspace as an **active** Member with a one-time welcome. With "Require admin approval" on, the page says "Request sent" and the membership is **pending**. |
| 2.1.3 | Email invitation       | Settings → People and access → Invitations → invite an address as Viewer. Copy the accept link (also in the server log on a self-hosted instance). Open it signed out, then sign in / sign up with **that** email. | `/invite/<token>` shows the workspace and role; accepting creates an **active** Viewer membership and lands in the workspace. Accepting with a different email is refused with a clear message.       |
| 2.1.4 | Second workspace       | Accept an invitation while signed in with an account that already belongs to another workspace.                                                                                                                    | A second membership is created; `/workspaces` lists both.                                                                                                                                             |
| 2.1.5 | Expired / revoked link | Revoke a join link or invitation, then open it.                                                                                                                                                                    | The preview says it is no longer valid; nothing is created.                                                                                                                                           |

### 2.2 Sign in & redirects

| #     | Check                           | Steps                                                | Expected                                                                  |
| ----- | ------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------- |
| 2.2.1 | Member sign in                  | Sign in as an active member. Visit `/` or `/signin`. | Redirect to `/employer/documents` (or `/workspaces` with 2+ memberships). |
| 2.2.2 | Old employee URLs               | Visit `/employee/documents` signed in.               | Redirect to `/employer/documents` — there is one app.                     |
| 2.2.3 | Protected route unauthenticated | Log out, visit `/employer/documents`.                | Redirect to `/signin`.                                                    |
| 2.2.4 | Suspended everywhere            | Suspend a member's only membership, sign in as them. | Sent to `/workspaces`; every product API answers 403.                     |

### 2.3 Pending approval

| #     | Check          | Steps                                                  | Expected                                                                         |
| ----- | -------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------- |
| 2.3.1 | Pending member | Sign in as a member whose membership is `pending`.     | Redirect to `/employer/pending-approval`; the page names the workspace and role. |
| 2.3.2 | Approve        | As Owner/Admin, People and access → Members → Approve. | The person's next request succeeds; an audit event `member.approved` exists.     |

---

## 3. Employer flows

### 3.1 Upload (`/employer/upload`)

| #     | Check                 | Expected                                                                                                |
| ----- | --------------------- | ------------------------------------------------------------------------------------------------------- |
| 3.2.1 | Upload page           | Form to upload file(s); optional category/settings if present.                                          |
| 3.2.2 | Upload PDF            | Select a PDF, submit; success feedback and document appears in list or documents page.                  |
| 3.2.3 | Upload DOCX/XLSX/PPTX | Same for other supported types; no client/server crash.                                                 |
| 3.2.4 | Validation            | Invalid or oversized file shows clear error.                                                            |
| 3.2.5 | OCR (if configured)   | With OCR provider keys set, option to run OCR on scanned PDF; processing completes or fails gracefully. |

### 3.2 Documents (`/employer/documents`)

| #     | Check                           | Expected                                                                                            |
| ----- | ------------------------------- | --------------------------------------------------------------------------------------------------- |
| 3.3.1 | List loads                      | Document list (or sidebar) loads; can select a document.                                            |
| 3.3.2 | Document viewer                 | Selecting a document opens viewer (PDF/DOCX/XLSX/PPTX as applicable).                               |
| 3.3.3 | PDF viewer                      | PDF renders in iframe or native viewer; scroll/zoom ok.                                             |
| 3.3.4 | DOCX/XLSX/PPTX                  | Respective viewers render content without crash.                                                    |
| 3.3.5 | AI chat / Q&A                   | Chat or Q&A panel sends query; response returned (RAG); no 500.                                     |
| 3.3.6 | Document generator (if present) | Outline/citation/grammar/research/export panels open and behave; export works or shows clear state. |
| 3.3.7 | Simple query / Agent chat       | Query panel or agent chat returns answers; no infinite loading.                                     |

### 3.3 Usage (`/employer/documents?feature=usage`)

`/employer/statistics` and `?feature=analytics` redirect here (Analytics folded into the Usage tab).

| #     | Check           | Expected                                                                                                                         |
| ----- | --------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 3.4.1 | Owner or Admin  | Overview, People, Activity, Documents, You and Spending across the top; tiles, daily chart and tables load for 7/30/90 days.     |
| 3.4.2 | Data            | Overview totals match the People rows plus "No one person"; a person's page matches their People row; Export CSV holds the rows. |
| 3.4.3 | Member / Viewer | Only "Your usage", from any link; the workspace median under each tile (from 3 members); `/api/usage/people` answers 403.        |
| 3.4.4 | Old links       | `/employer/settings#usage.pricePerMillionTokens` opens Usage › Spending with the row in view.                                    |

### 3.4 People and access (`/employer/settings#people`) (Only if working on access)

| #     | Check               | Expected                                                                                                                                                                                  |
| ----- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 3.5.1 | Members             | List loads with role, status, groups; counts (active / pending / suspended) match.                                                                                                        |
| 3.5.2 | Change role         | An Admin can make a Member a Viewer but not an Admin; an Owner can. Your own row has no actions. The last Owner cannot be demoted or removed.                                             |
| 3.5.3 | Suspend / reinstate | Suspending a member makes their next request 403; reinstating restores it. Audit shows both.                                                                                              |
| 3.5.4 | Groups              | Create a group, add two members, grant it a restricted folder; both see the folder. Deleting the group warns how many people lose access and removes the grant.                           |
| 3.5.5 | Custom roles        | Create a role with `documents.read` + `documents.delete`; owner-only permissions are not offered; a Member cannot create roles. Assign it and check the member can delete but not invite. |
| 3.5.6 | Audit               | Every action above appears newest-first with a plain sentence; filters and CSV export work.                                                                                               |

### 3.5 Folder access (`/employer/documents`) (Only if working on access)

| #      | Check                    | Expected                                                                                                                                                                                                                                                                                                                 |
| ------ | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 3.5.7  | Restrict a folder        | Folder rail → Share folder… → "Only people added below" → Save. The folder shows a lock for people who manage it and disappears entirely for a Member without a grant: not in the rail, not in `GetCategories`, its documents absent from the list, their content routes 404.                                            |
| 3.5.8  | Grant view               | Add the Member with "Can view"; the folder and its documents reappear for them; upload into it is refused for them (needs "Can edit").                                                                                                                                                                                   |
| 3.5.9  | Assistant stays in scope | Put a document with a unique sentence in the restricted folder. As the Member without a grant, ask about the sentence with every document selected (the "everything I can see" search): the answer does not contain it and cites nothing from that folder. `authz_retrieval_dropped_total` on `/api/metrics` stays at 0. |
| 3.5.10 | Restrict one document    | Document menu → Restrict access… → add one person. Everyone else stops seeing that document while still seeing its folder.                                                                                                                                                                                               |

### 3.6 Settings (`/employer/settings`) (Only if working on settings)

| #     | Check      | Expected                                          |
| ----- | ---------- | ------------------------------------------------- |
| 3.6.1 | Page loads | Settings form (profile, preferences, etc.) loads. |
| 3.6.2 | Save       | Changing and saving updates without error.        |

### 3.7 Contact support (`/employer/contact`) (Only if working on support)

| #     | Check      | Expected                            |
| ----- | ---------- | ----------------------------------- |
| 3.7.1 | Page loads | Contact/support form or info loads. |

### 3.9 Pending approval (`/employer/pending-approval`) (Only if working on authentication)

| #     | Check   | Expected                                                                                       |
| ----- | ------- | ---------------------------------------------------------------------------------------------- |
| 3.9.1 | Message | Clear "pending approval" message naming the workspace; product APIs answer 403 until approved. |

---

### 3.10 Growth › Brand (`/employer/tools/growth/brand`)

Growth is one app for the two halves of growing a company: **Brand** (make it
known) and **Prospects** (find the companies that will buy). One rail, two
groups; `/employer/tools/growth` opens on Brand. Reachable from the Studio
drawer (Tools → Growth), the ⌘K palette (Growth, Brand, Prospects), the
onboarding tiles, and `?feature=growth|brand|prospects|marketing|distribution`
on the workspace. The old routes `/employer/tools/marketing-pipeline`,
`/employer/tools/distribution` and `/employer/tools/prospects/*` redirect in.

Brand is the marketing tool reframed around running a presence, the way
Hootsuite does: compose once, schedule or publish, see the calendar, know
which accounts are connected. Posts are one row per network in
`brand_posts`; the worker's `brand-publish-due` cron (every minute) claims
due rows with one conditional update and publishes them through the existing
adapters (LinkedIn, X, Bluesky, Reddit). Without a worker (dev), the web app
runs the same claim after answering a calendar request that shows something
due, so scheduling works with no infrastructure.

**Accounts** are the deployment's credentials today (`LINKEDIN_ACCESS_TOKEN`,
`TWITTER_BEARER_TOKEN`, `BLUESKY_HANDLE` + `BLUESKY_APP_PASSWORD`,
`REDDIT_CLIENT_ID/SECRET/USER_AGENT`); a fresh dev setup has none connected,
and a post to an unconnected network fails with the network's error and stays
on the calendar as failed. Per-workspace sign-in is the next phase.

1. Open Growth: the rail shows Brand (Overview, Compose, Calendar, Campaigns,
   Accounts) above Prospects with its segment switcher; Overview says how
   many networks are connected and lists what is coming up and what went out.
2. Compose: type a post, tick LinkedIn and X, watch the counters; over 280
   characters the X row and preview turn red and the primary button disables.
   Choose "Schedule for" (defaults to the next quarter hour), Schedule → the
   calendar opens on this week with one block per network.
3. Calendar: click a block → the popover shows the text, the due time and the
   actions. Move it, cancel it (stays, struck through), delete a draft. When
   a scheduled time passes, the row reads "Due" and the header offers
   "Publish overdue now"; within a minute the due-check (or the worker) tries
   it, and with no credentials it lands as failed with the reason.
4. Compose → "Publish now" to Bluesky with credentials configured: the post
   goes out and the row shows "Published" with an Open link.
5. Campaigns: the generator, embedded; "Schedule…" beside "Publish" hands the
   edited post to Compose with the network preselected.
6. Accounts: each network's status, limit, cost note and what connecting
   takes. No credential is ever shown.
7. Harness: `/dev/growth` mounts every screen over the in-memory simulator
   (Brand endpoints included: a published post, a scheduled pair, a failed
   one, a draft; scheduling and publishing work in memory). `?reset=1` starts
   over.

### 3.11 Growth › Prospects (`/employer/tools/growth/prospects`)

Prospects is the reframe of Distribution: find the companies that would buy
what the workspace sells, profile them with cited evidence, find the people,
run the deal. It is the second group in the Growth rail (Tools → Growth in the Studio, the
⌘K palette's Prospects link, `/employer/documents?feature=prospects`, the
onboarding tile); `/employer/tools/prospects/*` redirects here. The rail's
"Back to Studio" returns to the workspace.

**In the app** the `/api/prospects/*` routes are an adapter over today's
Distribution data: a segment is a program, a company is a discovered
organisation, a deal is its relationship, people are the public mailboxes in
the dossier. Until the pipeline reframe lands: the segment's buyer type comes
from the program's partner kinds, sources are what the gather stage has, and
their switches are locked.

**Run modes.** Find companies picks the mode from the environment:

- **Keyless** (no chat model or no search key configured, which is every fresh
  dev setup): OpenStreetMap gives every real place with a website in each
  territory — of the OpenStreetMap kinds closest in meaning to who the
  segment sells to, chosen with the workspace's embedding model. Overpass is
  asked first where one request covers the territory: a region, or a country
  marked `small` in `keyless/geo.ts` (one answered request returns every
  place of a kind; it took 37 to 90 s when measured). When it does not
  answer, and always for the large countries (Germany, France, the United
  States …), Photon is swept letter by letter instead, at about one request a
  second and at most `PROSPECTS_PLACE_SWEEP_REQUESTS` (default 64) Photon
  requests per run, and the websites of what it found are read from the OSM
  API. What was asked is kept in `distribution_place_pools`, so a second run
  for the same kinds and territory asks the servers nothing when the pool is
  complete, and carries on with the sweep when it is not: until then the run
  sheet and the Runs table read "OpenStreetMap · more places on the next
  run". A region is swept over its own outline when Photon knows it. When
  all that could be swept is a box around its centre, a box was too dense to
  split, or names in the country are often not in Latin letters (the sweep
  asks by letter), the sweep cannot make the pool complete: only an Overpass
  answer can, and once no server is left to ask the row reads "not every
  place could be listed". The run ranks the whole pool and shortlists from
  it; the server log
  has one line per territory ("place pool NL shop=bicycle: 1722 places with a
  website of 2637 known, complete (overpass) …"). Each
  shortlisted site is read by the page profiler
  (home plus about/contact/careers pages) which records what the pages
  literally say as evidence — description, headcount, roles, countries,
  certifications, public mailboxes — and assembles the dossier. It runs in
  the web process after the response and updates the run row per stage;
  while it profiles, the run sheet and the rail read "profiling 12 of 25"
  from the companies stamped so far. Expect 1 to 6 min on the first run for
  a territory, depending on how the map servers and the sites answer, and
  less on later runs. Nothing is paid for. The Runs header says when this is
  the mode in use.
- **Live** (a chat model, `GOOGLE_AI_API_KEY` or `CHAT_BASE_URL`, plus an
  Exa, Serper or Foursquare key): queued to the worker; the research agent
  profiles each company. Needs credits.
- **Sample** (the switch on Runs): deterministic fixtures, inline, seconds.

Profiles are published into Sources only when `FILE_ACCESS_TOKEN_SECRET` is
set (the ingestion pipeline needs it); without it every row is kept and the
document is skipped, with one warning in the server log.

**Matching.** In every mode, companies are matched to the segment by meaning:
the brief ("retailers that would buy, stock or resell …") and each company's
own words are embedded, and a company must read more like that buyer than
like business in general. With a chat model configured, the closest
companies are then checked ("would this business buy this?") and a no takes
them off the shortlist. The check goes in rounds of ten: after each round the
ranking of everyone not checked yet is redone from the verdicts so far, and
the highest ranked go next, until the shortlist is full. Verdicts are kept,
one per company and segment, and the next run of the segment starts its
ranking from them and from your own decisions on its deals (qualified,
pursued or won is a yes; Not a fit is a no). The fit check's verdicts answer
one question: rewrite what the segment sells, who buys it or what rules a
company out, move its area, or switch it between buyers and companies like
a description, and they start afresh; your own decisions
always count. A kept verdict is also the answer the next time the same
company is gathered for the same question: the run's look at the listings
does not ask the chat model about it again. (A company that makes the list
is still researched, and checked again on what research found.) A verdict
given on a listing answers for 90 days, as long as the listing reads exactly
as it did; a yes from research answers for 90 days whatever the listing
says; a no from research stands, so that company is neither read nor
researched again. Research may ask a narrower question than the run (on a
segment with several kinds of buyer or areas, about one of them), and then
its no does not answer a run of the whole segment. A company you have
already decided on, for example one you qualified, is read again as before:
your decision outranks the fit check's. To see it, run a segment twice: the
second run reads only companies it has no standing verdict on (new ones,
listings that read differently, verdicts past their 90 days, and companies
you have decided on). The run
sheet's Shortlist step has a Fit check row: how many companies were read,
how many were known (answered by a kept verdict, said only when there were
any: "5 read, 12 known, 1 turned away") and how many were turned away. On a
later run where none were known, the right of the row says how many earlier
verdicts the ranking started from. If the fit check fails
part-way the row says where it stopped, and the places it left open go to the
next companies by meaning, unchecked (a company named outside the area that
was never read stays out); the run's warnings say so. They also say how many
companies were left out for area, for meaning and by the fit check. Without an embedding model the run matches by shared words, checks in
the fixed order, and says so.

The run's `caps` line and the Sources yield labels say which mode produced
it ("OpenStreetMap" for keyless; "Sample …" for fixtures). There is no
startup directory any more: it answered every segment with software
companies, whatever the segment sold.

**Areas.** On a segment with several areas, a company is filed under the area
its own listing names: the city or region the search returned for it, else a
city of the segment's that its name or description names. A listing that names
none of them is kept under the first area in its country. That area gives the
company its area score and is where research looks for its places. The fit
check after research asks about every area of the run, as the look at the
listings does. A lead an earlier run filed keeps the area it was filed under.

1. Open Prospects with no program: the rail says "No segment" and Home offers
   a box, "Who you sell to", for a text that says who buys, plus "Use a Chat
   answer" (recent Chat answers to pick from) and "Fill in the fields
   yourself" (a name, what you sell, industries and two-letter countries, as
   before). The segment switcher's New segment offers the same in a dialog.
   Read it opens **New segments**: one row per kind of buyer, with Where, What
   you sell and Not a fit shared by all of them. Places are checked as you add
   them; one that shares nothing with what was typed (try "fda") is flagged,
   and Create waits until it is used or removed. A name the workspace already
   has starts unticked. Create makes the ticked rows together, and each then
   offers Find companies. A text that names no buyers says so and offers the
   fields. Without a model, Read it says no model is set up and offers the
   fields, with no Retry.
2. In Chat, a finished answer has **Make segments**: Growth opens beside Chat
   on New segments, drafted from that answer, and names the question it
   answered. "Fill in the fields yourself" and back keeps it as that answer.
3. Runs → switch on **Sample data** → Find companies. The run completes
   inline; the sheet shows Sources (web ok, trade ok, places skipped),
   Shortlist, Profiles n of n, People skipped ("arrives with people lookup").
   Companies fills with the fixture organisations; each opens to a cited
   profile (dossier facts with superscripts to the evidence list).
4. Stage rules are the Distribution ones in plain words: Contacted needs an
   owner ("Take it"), Meeting needs a next step, Won needs an agreement
   recorded in Distribution; Proposal is disabled ("Not a stage in this
   workspace yet").
5. Add to outreach (Companies bulk bar, or a company page's "Draft to the
   public inbox") drafts a campaign in Email and logs a note on the deal.
6. Exclude adds the domain to the program's exclusion list and parks the
   deal as Not a fit; the Excluded view lists it; Include again reverses.
7. Live runs need the same keys and credits as Distribution and are queued
   to the worker; the Runs table and the rail indicator poll until done.

**Preview harness** `/dev/growth/prospects` (add `?reset=1` to start over) mounts
the same screens over an in-memory simulator with a richer fixture world.
Everything below can be exercised there without a login, a key or a credit.
The rail shows the segment "Fulfilment operators · EU", the views with
counts, and the segment switcher (the second segment is a draft).

1. **Home**: the serif headline names the segment. "To do" lists new high-fit
   companies, next steps due today and stale deals; each button lands on the
   right view. The funnel is one row; "Where companies come from" shows each
   source's yield and how many of its companies are in a deal.
2. **Companies**: views (All / New / High fit / Not contacted / Excluded) live
   in the URL. Type `/` to search, `j` `k` to move, `x` to select, `Enter` to
   open, `o` to add to outreach. Select three rows: the bulk bar floats up
   with Add to outreach / Move to Qualified / Exclude. "Move to Qualified"
   refuses companies that cannot move and says so in a toast.
3. **Company page** (open Delta Logistics): every sentence in About and Why
   they fit carries a superscript; hover shows the page and quote, click
   scrolls to the numbered evidence row and flashes it. The stage control
   lists every stage; illegal moves are disabled with the reason ("Needs an
   owner", "Needs a next step"). Open Nordlager Fulfilment: it is a lead with
   no owner — the menu refuses Contacted until you click "Take it". Set a
   next step inline, then Meeting is allowed. `↑` `↓` move between companies
   in the list's order.
4. **Add people to outreach**: the dialog preselects Verified and Found emails,
   disables Guess and Generic with the reason, and toasts "Campaign drafted in
   Email". On an excluded company (Excluded view → Globex Logistics) the
   button is disabled and the people rows say why.
5. **Find companies** (any screen): a sheet opens with the run's steps. Sources
   finish one by one over ~8 s with "41 found · 9 new"; Google Maps shows
   cities; OpenStreetMap and Trustpilot are skipped as off, Glassdoor as "no
   key". Then Shortlist, Profiles n of 25, People. "Run in background" closes
   the sheet; the rail keeps a "Finding companies · 4 of 7 done" indicator
   that reopens it. At ~19 s the run completes and five new companies appear
   in Companies (view New) and on Home. "Stop" ends a run early and keeps
   what was found.
6. **Runs**: the finished run is a row; expanding it shows the yield table per
   source with status words (ok / off / no key / rate limited).
7. **People**: filter by email status; only Verified and Found rows can be
   selected; Add to outreach reports how many were skipped and why.
8. **Deals**: board by stage (leads stay in Companies). A stale deal has a thin
   warn rule on the left and says how long it has been quiet. The card's
   stage menu enforces the same rules as the company page.
9. **Segment**: every field shows where it came from. Edit a chip list, save:
   the segment becomes a draft and "Find companies" refuses until you Confirm.
   Re-derive updates the date.
10. **Sources**: switches per platform; Glassdoor is disabled with "Needs
    SERPER_API_KEY". Turn OpenStreetMap on and start a run: it now appears in
    the step list. The rail's Sources count follows the switches.
11. **New segments** (`/dev/growth/prospects/new`): no model is called. "Use a
    Chat answer" lists two answers from one chat. The one about who buys
    drafts four PickBot segments with places and Not a fit; the pricing one
    names no buyers and says so. Type "fda" in Where to see a flagged place.
    Any other text is read with a crude "sells to …" rule.
12. **Themes**: the harness follows `data-theme` on `<html>`; check both.

Design rules for the surface are in
`apps/web/src/app/employer/tools/prospects/DESIGN.md`. The simulator's rules
are covered by `apps/web/__tests__/prospects/simulator.test.ts`; the adapter's
stage mapping, reasons and run steps by `adapter.test.ts`.

## 4. Members and viewers (Everyone shares one document screen; what differs is what their role permits)

### 4.1 Member

| #     | Check           | Expected                                                                                                    |
| ----- | --------------- | ----------------------------------------------------------------------------------------------------------- |
| 4.1.1 | Documents       | Only folders and documents in the member's scope are listed (see 3.5.7).                                    |
| 4.1.2 | Upload / rename | Allowed into workspace-visible folders and folders they can edit; refused elsewhere. Delete is not offered. |
| 4.1.3 | AI Q&A          | Every search scope works; answers are limited to what they can read.                                        |
| 4.1.4 | Studio          | Settings is not offered; Workspace/People is not offered without `members.view` actions.                    |

### 4.2 Viewer and Guest

| #     | Check  | Expected                                                                                                   |
| ----- | ------ | ---------------------------------------------------------------------------------------------------------- |
| 4.2.1 | Viewer | Can open, search and download; upload, rename and delete are not offered and the APIs answer 403.          |
| 4.2.2 | Guest  | Sees only folders explicitly granted to them (or to the Guest role); workspace-visible folders are absent. |
