# @launchstack/pipelines

## 0.2.0

### Minor Changes

- dbef947: Add the public Accelerator Program Catalogue schema and validation contract, including sourced narratives, logos, locations, and deadline-aware Cycles. Form filling is deprecated for this feature; Form metadata, company-fit scoring, and AI execution are excluded from this schema-only change.
- 755d456: Narrow Accelerators to Program discovery and company-fit matching. Preserve compact,
  fully clickable Program rows, official logos, sourced locations, saved fit rings,
  Program profiles, fit explanations, Cycle information, and official website and
  application links.

  Remove Form navigation, application creation and answer editing, autosave, submission
  tracking, AI drafting, and selected-text suggestions from the UI, API, and active run
  engine. Preserve historical database columns and migration history without exposing
  old Accelerator answers through Grants.

  Allow Program Cycles without Form metadata so Catalogue coverage does not depend on
  scraping application questions. Keep schema-version-2 records compatible, sourced
  provenance intact, explicit paid matching, stale-result handling, and full-document
  access checks.

  Refuse run completion when the credit ledger declines the final debit, so matching
  output cannot commit without its charge. Keep the existing cloud and self-host
  metering policies unchanged.

- 4b5f1c0: Require a sourced logo for every accelerator Program and advance Catalogue records
  to schema version 2. A logo references a committed local image and an existing
  Program source; the operator command also rejects missing or empty image assets.
  Version-1 records must be updated and re-imported before using the updated UI.

  Display official logos beside Program names on Catalogue cards and detail pages.
  Include local official marks and source provenance for YC, aboveA, and Techstars
  London. Serve the images locally instead of contacting third-party logo hosts when
  someone opens the app. Update Person A's collection and handoff requirements to
  include each Program's logo asset and source.

- b24d110: Add Supported-accelerator data for Accelerators: past accepted companies with
  embeddings for similarity search, and published application responses with their
  provenance (original or unverified copy) and caveats. Y Combinator is the first
  Supported accelerator; an operator collector fills it from the public yc-oss mirror
  and founder-published pages without requesting ycombinator.com; an application
  whose page lost either anchor is skipped, and only http(s) company links are kept.

  Add a company-private application tracker: one opportunity per company, Program
  and cycle, with priority, manual status, notes, next action, planned deadline and
  tasks. Choosing a cycle upgrades a Program-only opportunity in place; a later cycle
  is tracked separately. A date-only official deadline is planned against as a date
  (`plannedDeadlineOn`), never given an invented time. Tracking never submits
  applications or starts paid scoring.

  Rubric `fit-v2` (replacing `fit-v1`): the "Similar past companies" area is graded by
  rule for Supported accelerators from past-company similarity, and the rubric is
  exported from `@launchstack/pipelines/accelerators/fit`, a subpath without Node-only
  dependencies. Scoring runs take the chosen `programIds`, are batched, and are priced
  per Program scored.

  Program dossiers (`@launchstack/pipelines/accelerators/intelligence`) now carry deal
  components, intake, application routes, format and location, and per-facet tags filled
  by the deterministic scraper in `services/accelerator-scraper`.

  Application routes are kept once per page (https preferred, tracking parameters
  removed), and quoted deal wording is rejoined from overlapping quote windows and cut
  at sentence boundaries, with "…" marking a cut that has none. A scraped deal gets no
  generated summary; its components carry the terms.

  Fit freshness hashes the company profile without its build time (`hashProfile`), so
  rebuilding an unchanged profile leaves saved results current. Evidence typed into the
  company profile (`origin: "profile"`) rests on no document: `documentEvidence` leaves it
  out of document readability, provenance and export checks, so drafts that cite it can
  still be rewritten, reviewed, reused and exported.

  News, press, announcement and case-study pages give a Program only announcements
  (deadlines, intake, applications open, routes), never its deal, location, format or
  acceptance rate. The low end of an acceptance-rate range must be a percentage, so
  "2021 - 5%" is a plain 5%.

- 862fabc: Add the shared Accelerators base: versioned, sourced Program/Cycle/Form contracts,
  validated installation-operator imports, company-private fit results and Form
  snapshots, and typed answers with atomic expected revisions. Publish selected-text
  Suggestion and Apply contracts for the separately delegated editing feature.

  The web workspace provides Program list/detail, explicit company-profile matching,
  manual save/reload, and real AI drafting into empty prose Fields. Require current
  unrestricted company-document access for reads, writes, generation, and result
  finalization. Accelerator output, credit debit, and run completion commit together;
  stale answers, revoked access, and debit failures cannot publish a generated result.
  Keep Accelerator Applications and runs out of grant-specific reads and actions.

  Use Node's explicit web-stream read-result type in the LLM usage meter so its
  published build does not depend on ambient DOM types.

  Include sourced YC, aboveA, and Techstars London reference records. YC's current Form
  is login-gated and Techstars' complete current Form is unconfirmed; neither can start
  an Application. aboveA supplies the checked public Form for the complete editor and
  drafting demonstration. A local-only seeder uses the synthetic Northwind fixture for
  Core Profile demonstrations, without presenting it as a real applicant.

  Person A still owns further Catalogue coverage. Person B still owns selected-text
  AI generation, preview, Apply/Cancel controls, and their end-to-end integration.

- cff002c: Export the Accelerators Program, fit, intelligence, past-company and tracker types
  (`@launchstack/pipelines/accelerators`, `/fit`, `/intelligence`) that the Accelerators
  screens read. Types and pure functions only; no tables, queries or model calls.
- 6988784: The campaign generator writes for nine more networks: Instagram, Threads,
  Facebook, TikTok, YouTube, Mastodon, Hacker News, Product Hunt and Discord.
  They are draft-only: `platform-profiles` gains `DraftOnlyPlatformEnum` and
  `CampaignPlatformEnum` (the four Brand posts to, then these), a profile for
  each with the network's own structure, limits and hashtag cap, and
  `isPublishPlatform`. `MarketingPlatformEnum` is unchanged and is still the
  only vocabulary the publish adapters, `brand_posts` and channels accept.

  A profile can now carry `promptName` (what prompts and trend searches call
  the network) and `formatRules` (for a post that is labelled parts: a video
  script, a launch page, a Show HN submission). The pipeline's input, the
  generator, refinement, the quality gate and trend research take
  `CampaignPlatform`; the judge scores a draft-only network against its
  profile's norms (`platformNormsReference`) instead of the X rubric.

  Hacker News and Product Hunt drafts leave a blank in square brackets (for
  example `[one line: what the product is]`) where the company context does not
  say what the product is, how it works, why it was built or how it differs,
  instead of a guess. Their structure templates tell the gate, refinement and
  the judge to keep a blank.

- 9b0620b: One company profile, read only from sources about the company.
  `@launchstack/pipelines/company-metadata` now sorts every source (about the
  company, someone else's, nothing to read), drops reference lists, tables and
  figure residue before extraction, and keeps a fact only with a quote found in
  a source about the company. The profile is reassembled from the sources that
  count plus a person's edits, so deleting or setting aside a source retracts
  what it said. New: `rebuildProfile`, `refreshForDocument`,
  `catchUpAndAssemble`, `recordOverride`, `applyFactEdit`/`resetFactEdit`,
  `profileView`; `refreshForDocument` reports the profile as building until it
  is reassembled.

  Breaking: the Proposals org profile (`proposal_profiles` and its builder) is
  removed; Proposals stages read the company profile. `@launchstack/tools`
  `company-context` moves to metadata schema 1.1.0 (`profile.summary`,
  `profile.applicant_type`, `profile.focus_areas`, `profile.facts`) and adds the
  `company_profile_sources` table.

- bb64f34: Add the distribution pipeline: a vertical that finds importers,
  distributors, wholesalers and retail accounts for a company's offering,
  researches each candidate with a bounded agent whose every fact must cite a
  page it fetched, scores fit with a deterministic rubric, and runs the
  relationship through enforced stages to a signed agreement. New tools:
  `place-search` (extracted from client-prospector, targeting perspective is
  caller data), `org-resolver` (deterministic organisation identity),
  `web-research`'s `fetchReadable` (SSRF-guarded readable-page fetch), and the
  `trade-data` and `compliance-screen` ports (null defaults; OpenSanctions
  yente adapter included). `PlannedQuery.category` widens to a string label.
  `TokenService` gains `distribution_research`.
- fd146b0: A refused stage move now says what it was as values beside its English
  message: `StageTransitionError.details` carries the stages involved, the
  moves that were allowed and the missing requirements, and each
  `StageRequirementError` names its `target` stage. The app words a refusal
  in the reader's language from these; the messages are unchanged.
- 5de9e65: The Google Drive connector exports Google Docs as Word (`.docx`) instead of
  Markdown, so a synced Doc keeps its formatting. An export action can name a
  `fallback` target (new `ExportTarget` type): Docs fall back to Markdown when
  Drive refuses the DOCX as over its ~10 MB export cap, and the collected item
  then carries the fallback's MIME and extension. Fingerprints are unchanged,
  so a Doc stored as Markdown becomes `.docx` the next time it changes in Drive.
- c2437d7: Add the extraction vertical (`@launchstack/pipelines/extraction`): read the same fields out of many documents into one table, a row per document and a cell per field, each value with the quote and page it rests on. Reads whole documents in batches, keeps a value only when its quote appears in the text, types values (text, number, date, yes/no, list), and can take a second look at image files with a vision model.
- ba11446: Reorganize the engine by feature (ADR-008). The kind-based packages
  (protocol/application/adapters/core) dissolve into feature packages that
  each own their tools, wire contracts, and clients; the product verticals
  move to the top-level pipelines/ tier. Nothing was ever published under
  the old names, so they are deleted rather than deprecated.
- 6f0bb79: Add `connectors/microsoft-365` (OneDrive and SharePoint files) and `connectors/outlook` (mail conversations and attachments): framework-free Microsoft Graph connectors that produce knowledge items for a host sink, with read-only delegated scopes.
- c5e18d3: Add the Notion and Obsidian connectors to the connectors vertical.
  - **`@launchstack/pipelines/connectors/notion`**: a thin Notion API client
    (`/v1/search` for page discovery and the page Markdown endpoint for content,
    pinned to `Notion-Version: 2026-03-11`, with 429/5xx retry) and a
    `syncNotion` run under the `KnowledgeSink` contract. Change detection uses
    `last_edited_time`; every run is a full listing, so deleted or un-shared
    pages come back as `missingSourceIds`. A database row's properties render
    above its body.
  - **`@launchstack/pipelines/connectors/obsidian`**: `importObsidianNotes` for
    batches of vault notes. Frontmatter, wikilinks, embeds, comments and block
    ids are rendered for reading, and a note's sha256 skips unchanged notes on
    re-import. The browser-safe path rules (`isVaultNotePath`,
    `normalizeVaultPath`, `noteFolder`) are also exported on their own at
    `@launchstack/pipelines/connectors/obsidian/paths`.

- 2794a51: A Prospects run takes a kept fit verdict as the answer instead of asking the
  chat model about the same company again.
  - `fillShortlist` takes `known`: verdicts already in hand, by id. Such a
    company is never put to `judge`. Its turn comes where it would have come
    and its verdict is the answer, taken and taught to the learner exactly as
    the judge's would be. So a round is the same companies' turns with or
    without them, and when the judge would have repeated the kept verdicts the
    shortlist is the very one a run that asks about everyone makes (without
    `maxChecks`, which a run does not set: a verdict in hand is not a check).
    The result gains `known` (the ids answered that way, in order); `checked`,
    `rounds` and `verdicts` count only what `judge` was asked.
  - `standingVerdict` decides whether a kept verdict still answers for a
    company that was gathered again. The question is matched by the caller: the
    verdict was kept under the run's `segmentKey`. A verdict given on the
    listing answers while the listing reads as it did then, for
    `KEPT_VERDICT_DAYS` (90). A yes from research answers for the same 90 days
    whatever the listing says now. A no from research stands, so a company
    research ruled out is not read, and not researched, a second time for as
    long as the segment asks the same question.
  - The resolve step reads the queue's kept verdicts (`listKeptVerdicts`) and
    passes the standing ones to the loop. A no that answered counts in the
    run's "left out" warning with the fit check's own. A fit check that breaks
    off does not hand a place it left open to a company an earlier run turned
    away.
  - A company a person has already decided on in the segment (qualified,
    pursued, won or not a fit, as `fitDecision` reads the deal's stage) gets no
    kept verdict from `listKeptVerdicts`, so it is asked about as before: a
    person's decision outranks the fit check's, here as in `listFitExamples`.
    Without this a research no could keep a company a person had qualified off
    the run's list.
  - The resolve step keeps only what the fit check said in this run (it passes
    `saveFitVerdicts` those verdicts and no others), so a verdict that answered
    keeps its date and does not outlive its 90 days. In `saveFitVerdicts`, a
    later look at the listing still leaves a research verdict for the same
    question in place, but only while that verdict answers: a yes from research
    older than 90 days is replaced by what the listing says now.
  - `FitCheckSummary.known` (optional): how many companies came up and were not
    asked about. `rejected` counts a kept no that answered as well.

  A failure to read the kept verdicts never stops a run: every company is
  asked about, as on a first run. What is spared is the look at the listings: a
  company that makes the list is still researched, and the fit check after
  research still asks every time, since it reads what research found, not the
  listing. Research may ask a narrower question than the run (one kind of buyer,
  one area); its no is then kept under that question (`researchVerdictKey`) and
  does not answer a run of the whole segment.

- bdabd2e: Live distribution runs find companies through Exa's company index instead of
  news search (new `searchCompanies` / `describeCompanies` ports; general web
  search when Serper is the only key), and a new `lookalike` source searches for
  companies like the program's customers: the new `customerDomains` on
  `ProgramInput` / `ProgramRecord` (column `customer_domains`) and its won deals,
  up to five seeds a run. Customers join the exclusions. The research agent's
  `search_web` and competitor analysis use general web search, and the discovery
  playbook plans queries that describe the companies themselves.
- 3d270fc: The no-key place search of the distribution pipeline
  (`createKeylessPorts().searchPlaces`) returns every place of a segment's
  OpenStreetMap kinds in a territory instead of the first 40 the map servers
  return. It asks Overpass first where one request covers the territory
  (`gatherPlacePool`), sweeps Photon letter by letter with box splitting when
  Overpass does not answer and for the large countries (`runSweep`,
  `readPlaceTags`), and keeps what it asked in a `PlacePoolStore`, so a later
  run carries on where the last one stopped and a complete pool costs no
  request. `createDbPlacePoolStore()` keeps pools in the new table
  `distribution_place_pools`; a host that passes no `placePools` gets a store
  that lasts as long as the process.

  New options on `createKeylessPorts`: `placePools`, `sweepRequestsPerRun` (the
  most Photon requests one run may send; default
  `PROSPECTS_PLACE_SWEEP_REQUESTS`, else 64; 0 asks Photon nothing),
  `placesPerTerritory` (default 2,000), `throttle`, `placeLimits` and
  `overpassUrls`. Photon, the OSM API and Nominatim are asked one request at a
  time per host with a pause (`createHostThrottle`).

  `gather` reports a place source whose search knows it has not seen everything
  as `degraded`: with the detail `MORE_PLACES_DETAIL` ("more places on the next
  run") while a later run has something left to ask, and with
  `NOT_ALL_PLACES_DETAIL` ("not every place could be listed") when none has. A
  search marks such results with `moreOnNextRun` or `notEveryPlace`.
  `locateCity` also returns the box of a place's outline when Photon knows it.

- 8d8b82a: Make Prospects runs durable (agentic durability review, Growth).
  - Runs always end (G1): an inline keyless run fails its row on any error,
    beats its row every 30 seconds and ends after 45 minutes; `failStaleRuns`
    ends an inline run whose row is silent for 3 minutes. Stop works (G13).
  - A run whose job could not be queued is failed instead of left queued (G2).
  - Research is billed once per run and company (G4): a repeated step reuses
    this run's research, debits are unique per reference, and a run's credits
    come from the ledger (`DistributionPorts.creditsForRun`).
  - A refused debit ends the run as out of credits and counts only accepted
    debits (G5): `debitCredits` reports `"charged" | "already_charged" |
"refused"`, `hasCredits` is checked before research, and runs record an
    `endReason`.
  - A company whose research keeps failing is that company's result
    (`couldNotResearch`, `RunSummary.unresearched`); the run completes (G12).
  - One live run per segment (G14): `createRunIfIdle` throws
    `RunInProgressError` while one is going.
  - Run lifecycle from `growth/prospects-run-lifecycle`: frozen run input,
    per-run results, rerun, clarifying questions. In `@launchstack/tools`,
    `publicHttpsUrl` keeps page pictures to public https URLs.

- 2794a51: The Prospects fit check learns as it goes, and a run keeps what it learned.
  - The shortlist's fit check asks about ten companies a round, where it asked
    about two per open place (fifty in the first round of the default 25-place
    shortlist). After each round `fillShortlist` re-ranks everyone not checked
    yet from the verdicts so far (`createShortlistLearner`: LinUCB over the
    candidates' embeddings) and asks about the highest ranked next. Before any
    verdict the learner's prediction is the fixed relevance ranking; from the
    first round on it adds a bonus for companies unlike the ones already asked
    about, so the first round is close to the fixed order, not equal to it.
    Companies matched by shared words (no embedding model) are checked in the
    fixed order and rounds as before.
  - Verdicts are kept in the new table `distribution_fit_verdicts`, one row per
    company and segment (`saveFitVerdicts`, `listFitExamples`). The next run's
    ranking starts from them and from the stage people moved the segment's
    deals to (`fitDecision`). The fit check's verdicts are kept under the
    question they answered (`segmentKey`: offering, categories, constraints,
    buyer kinds and area, as the run narrowed them, and whether the segment asks
    who would buy or which companies match), so a segment that was rewritten,
    moved or switched to "companies like this" starts afresh. The check after
    research asks about the one kind of buyer a company was filed under, across
    the run's areas: its yes is kept under the run's key, its no under that
    narrower question's own key (`researchVerdictKey`), so on a segment with
    several kinds a no to one of them is not taken for the segment's answer.
    People's decisions always count.
  - A fit check that breaks off part-way no longer leaves a shortlist of only
    the companies it got through: the places it left open go to the next
    companies down the ranking, unchecked. A company named outside the
    segment's area that the check never read stays out, as it does with no fit
    check at all. The run's warning says which of the three happened: nothing
    was checked, part of the list is unchecked, or the list holds only the
    companies that were read.
  - `RunSummary.fitCheck` (optional) says how many companies the fit check read,
    in how many rounds, how many it turned away, how many earlier verdicts the
    ranking started from and whether it broke off (`incomplete`). `Relevance`
    gains optional `vectors` and `measure`.

  The table comes with the app's migration
  `20261204044511_distribution_fit_verdicts`. A failure to read or keep verdicts
  never stops a run: it learns from its own verdicts alone. When the learner
  cannot be built, or cannot rank, the fixed ranking takes over.

- 8e2e7cc: Web search is provider-agnostic. One setting, `SEARCH_PROVIDER`, picks the
  engine for every search from a provider registry (`SEARCH_PROVIDERS`): `exa`
  (`EXA_API_KEY`), `serper` (`SERPER_API_KEY`), `brave`
  (`BRAVE_SEARCH_API_KEY`), `tavily` (`TAVILY_API_KEY`) or `searxng`
  (`SEARXNG_URL`, a self-hosted SearXNG instance with JSON output enabled).
  Unset or empty, the first provider with a credential wins, in that order, so
  Exa-first setups behave as before. A named provider without its credential
  turns web search off, logged once and reported by `describeSearchSetup()`,
  instead of switching to another engine. The trend-search strategies
  `fallback` and `parallel` are removed; configurations that still set them are
  treated as unset.

  `searchWeb` (general) and `executeSearch` (news, for trend search) run on the
  active provider. `searchCompanies` / `describeCompanies` use Exa's company
  index and run only while Exa is the active provider; `companySearchAvailable()`
  says so. With any other provider, Prospects discovers companies through
  ordinary web search on that provider, and lookalikes are off.

- b08dc2a: Scenarios contract v2: durable, exactly-once runs and evidence-grounded people.
  - `@launchstack/pipelines/scenarios/v2`, plus its `db`, `engine`, `stages`,
    `graph-http` and `read` subpaths: a v2 run is a plan of units, each executed
    under a fenced lease.
    - A unit's outputs, its credit settlement and its journaled model replies
      commit in one transaction.
    - Acceptance, idempotency, the first hold and the dispatch outbox are one
      transaction.
    - Graph mode builds a Graphiti + Neo4j graph through the private
      `services/scenario-graph`.
    - Cast fields carry a basis (source, inferred, assumed, unknown) and
      evidence ids.
    - A finished run replays from its recorded turns with no model calls.
    - Contract v1 runs are unchanged.
  - `@launchstack/llm`: `resolveChatModel({ longWait: true })` sends a request
    through undici's own client, so a timeout longer than Node's five-minute
    limit on waiting for reply headers is honoured. `longWaitFetch` and
    `NODE_FETCH_HEADERS_TIMEOUT_MS` are exported.
  - `@launchstack/simulation`: a persona can carry its cast `slotId` and the
    facts it `knows`, and new model purposes cover the ontology, the cast plan
    and the attributed cast.

- 7cd2a4c: Distribution gains a draft-segments step, at `@launchstack/pipelines/distribution/draft`.
  `draftSegments` (and `draftSegmentsWithUsage`, which also returns the model's
  token usage) reads a pasted text, such as a Chat answer about who buys, into
  draft segments: one per kind of buyer, with the kinds, the places it names,
  who is not a fit, who uses the product, and what is sold (from the text, a
  context, or the company profile as the last resort). Lines it could not place
  come back in `notKept` rather than being dropped. A text about what is sold,
  not who buys, makes no segments.

  The model's answer is normalized before it is returned: names cut at a word to
  `SEGMENT_DRAFT_LIMITS.nameChars` without a dangling "and", segments of the same
  name merged, each kind kept once across the draft (lower case, acronyms as
  written), a segment with no kinds searching for its own name, places kept only
  when the text names them, and every list capped by `SEGMENT_DRAFT_LIMITS`. The
  prompt is the new `draft-segments` playbook (`PlaybookName` gains it).

- b71b451: `fetchReadable` keeps a page's links. `ReadablePage.links` (new, optional) lists
  every `<a href>` of an HTML response in document order as `{ url, text }`:
  relative targets resolved against the URL that answered (or the page's
  `<base>`), fragments dropped, http(s) only, and an icon link's aria-label,
  title or image alt standing in for its words. `extractPageLinks(html, pageUrl)`
  is exported for callers that already hold the HTML. The page `text` is
  unchanged.

  The distribution pipeline's keyless site reader follows the homepage's own
  links instead of guessing 13 paths on every site. It reads the homepage, then
  the pages its links name as contact, imprint, about or team (by the words in
  each link, in the languages of the countries the keyless search serves), never
  a login, account, cart or search link, and guesses paths only when the
  homepage has no link to follow. A site gets 4 requests instead of up to 14.
  Replayed on 180 recorded company sites: a contact email on 74% of sites (was
  58%) for 3.9 requests a site (was 13.3).

  For callers of the keyless reader:
  - `KeylessProfileLimits.maxPages` is replaced by `maxRequests`: HTTP requests
    per site, the homepage included, counted whatever comes back.
  - `createKeylessPorts`' option `pagesPerCandidate` is now
    `requestsPerCandidate`.
  - `profileFromPages` is `readSite` (which pages) followed by
    `dossierFromPages` (what they say); both are exported, with
    `DEFAULT_KEYLESS_LIMITS` and `GUESSED_PATHS`.
  - The profiler's version string is `keyless-profile/v2`.

- 6296b88: Vantage: `undoDecision` takes back a decision just recorded — clears the
  topic's decision and removes the commitment it opened, in one transaction,
  and never removes a commitment opened from another topic. It backs the Undo
  on the web app's one-click Commit.
- f24eaba: Add Vantage, the weekly founder-meeting loop: an evidence inbox and dated
  metric observations go in; a draft agenda comes out whose every fact cites
  its source (the deployment's chat model when one is configured, deterministic
  rules otherwise); a recorded decision opens a commitment that next week's
  agenda checks. New subpaths `@launchstack/pipelines/vantage` and
  `@launchstack/pipelines/vantage/schema` (seven product tables), plus the
  shared-only weekly update renderer and CSV metric import.
- 967e3ea: Add the Google Drive connector to the connectors vertical: a thin Drive v3
  fetch client, Picker-scoped discovery/collect/sync under the `KnowledgeSink`
  contract, and export rules for Google-native files, exported at
  `@launchstack/pipelines/connectors/google-drive`. The shared connector
  contract widens `KnowledgeItem.content` to `string | Uint8Array` (with
  `contentByteLength`/`contentToBuffer` helpers) so remote connectors can carry
  binary formats; text-only sinks must narrow and reject bytes.

### Patch Changes

- 2edb3a3: Accelerators fit scoring holds up against bad model output and scraped
  catalogue text.
  - `@launchstack/pipelines`: `settleEligibility` decides eligibility by a fixed
    rule, so a bare "ineligible" with no evidence no longer hides a Program.
    Each Program's catalogue text is fenced in the grading prompt with source
    ids scoped to that Program, and `sanitizeCatalogueProgram` cleans catalogue
    records at import.
  - `@launchstack/scheduler`: a workflow can set `queuedExpiryMs`, a queued
    expiry shorter than the service's own, so a run someone is waiting on fails
    as never started within minutes instead of holding its job for a day.

- 93bf1a4: Add catalogue version and by-id read queries for Accelerators
- eb30bb5: Accelerators scoring runs report each chosen Program's progress and score, and
  catalogue names can be read by id
- 8094571: Brand posts publish at most once.
  - `@launchstack/tools`: the X and Reddit adapters no longer retry a create
    that may have gone out (a 5xx, a dropped connection, an unreadable
    success). They fail without `retryable`, with the "did not confirm the
    post, so it may have gone out" wording LinkedIn and Bluesky already use.
    Only a 429, and a Reddit sign-in that failed before anything was
    submitted, are retried.
  - `@launchstack/pipelines`: `sweepStaleBrandClaims` moves a post stuck in
    `publishing` for `STALE_CLAIM_MINUTES` (15) to `failed`, never back to
    scheduled. Updates and deletes apply only to the status they read, so an
    edit can no longer undo a publish claim.

- 519c29c: The campaign generator no longer takes a company or product that merely shares
  our name for ours. Its two web-research stages search on the company's name,
  so they find unrelated namesakes; those pages were being summarised as facts
  about us, listed as strategy `keyProof`, and written into drafts.
  - Trend search: the synthesizer says who each result is about (`subject`:
    `market`, `company` or `namesake`) and drops namesakes for every caller.
    `SearchResult.subject` is new and optional. Campaign research keeps only
    `market` results.
  - Competitor analysis: the analyst is shown "Our company" and "Web search
    results" as separate labelled blocks; `ourAdvantages` may only restate the
    first.
  - Strategy: the context is banded into ABOUT US (the only source for
    `keyProof`), THE OUTSIDE WORLD (competitors, the analyst's view, trends) and
    OUR EARLIER POSTS (past angles, so one bad run does not teach the next).
  - Generation: the company context outranks the strategy; a product in a trend
    reference is never ours.

- e272f4a: The campaign claim check treats the workspace's own company profile as a
  source. `checkClaimSources` now judges every claim against the profile
  (`getCompanyProfileLines`: the company's description, industry, headcount and
  its profile facts) as well as its documents, so a draft that restates the
  company's description of itself is no longer "unsupported". A profile-backed
  claim carries `match.source: "company-profile"`; a claim the profile
  contradicts is "contradicted" even when a document states it; a profile that
  cannot be read or judged leaves claims "unchecked", never "supported".
- 587ce71: The distribution pipeline's fit check after research no longer sends email
  addresses or phone numbers to the chat model. `enrichCandidate` asks the fit
  judge about each researched company with the company's name and listing
  description, the dossier's summary, its risks and up to 20 evidence claims.
  With the keyless site reader those claims are sentences from the company's own
  website, and they carry its mailboxes and sometimes a phone number. Each of
  those texts now passes through `withoutContactDetails` (new, in
  `distribution/redact.ts`) before it is joined and cut to length: an email
  address becomes `[email]` and a phone number `[phone]`.

  What is stored and shown is unchanged: the dossier, its contact channels, the
  evidence and the published profile still hold every address and number. No
  other call changes.

  A phone number is told from the other numbers in a text. Digits are a phone
  number when the text says so (a `+` country code, or "tel", "mobil", "fax" in
  front of them), or when there are eight or more of them, written the way
  phone numbers are, and they do not read as something else. Years, dates,
  opening hours, amounts (a currency, a percent sign, thousands in threes),
  a street number beside a postcode, and numbers the text calls a registration,
  VAT or customs number ("Org.nr.", "MVA", "KvK", "Company No.", "HS") stay. A
  number that could be either goes: a bare nine digits in threes is how Spanish,
  Portuguese, Polish and Czech phone numbers are written, and also a Norwegian
  organisation number with nothing beside it to say so. Not caught: a local
  number of fewer than eight digits with no label and no country code, digits
  glued to letters, and an address or number spelled out in words.

- fc83cb5: Gemini 3.8 Flash replaces the 2.5 family everywhere a model is defaulted.
  Google stopped serving `gemini-2.5-*` to new API keys, so a fresh deployment
  404'd on transcription, VLM enrichment, NER, reranking and table summaries.
  - `GEMINI_DEFAULT_MODEL` and `GEMINI_FAST_MODEL` are `gemini-3.8-flash` (there
    is no 3.8 Flash-Lite).
  - New preset `google/gemini-3.8-flash`, verified against Google's
    OpenAI-compatible endpoint. The `google/gemini-2.5-*` presets still resolve
    but are marked `deprecated`, and the config loader warns once naming the
    replacement.
  - The image tool defaults to `google/gemini-3.1-flash-image` (no 3.8 image
    model is published).

  Fixes found running the whole pipeline against Gemini:
  - Embeddings accept Gemini's response shape, which has no `usage` and omits a
    zero `index`; ingestion previously failed every batch against Gemini.
  - Structured output in `json-schema` mode sends a plain JSON Schema. LangChain
    used to hand the Zod schema to OpenAI's strict helper, which refuses any
    `.optional()` field that is not also `.nullable()` before a request is sent
    (the founder weekly review and the prospector's discovery plan). Literals go
    out as single-value `enum`s, because Gemini ignores `const`. When an endpoint
    refuses the schema with a 400, as Gemini does for one it judges too complex,
    the call is retried once without size bounds (Zod still enforces them), then
    falls back to the prompt-based JSON path.
  - Ingestion fetches root-relative `/api/files/{id}` references (audio
    transcripts, archive members) through the storage port instead of a bare
    `fetch`, which could not parse them.
  - The document converter's `/route` call is signed like `/convert`; unsigned it
    was a 401, so vision routing silently fell back to the default provider.

- 60f1d37: Post-writer runs can always be brought to a final state. New run helpers:
  `requeueMarketingRun` stamps the heartbeat when a run is re-sent,
  `listAbandonedMarketingRuns` and `failAbandonedMarketingRun` let a reconciler
  find runs with no sign of life and end those out of attempts, and
  `failUnclaimedMarketingRun` fails a queued run whose start event could not be
  sent.
- ad82eb6: Outreach writes only to a prospect's own, quoted mailbox.
  - `chooseOutreachMailbox` (new export `distribution/outreach-mailbox`)
    accepts an address only on the organisation's own domain or a subdomain,
    quoted verbatim in evidence the channel cites.
  - The dossier grounding step keeps an email address, phone number or
    decision maker's name only if a quote its row cites contains it.
  - `emailsInOtherCampaigns` lets drafting skip addresses another campaign has
    sent to or still holds for sending.

- 4d49868: Company-profile passages quote a chunk as the document has it, without the
  backslash the chunker now puts before a plain-text line that opens like a
  heading.
- 1977650: Add an internal draft Claim and ClaimVerdict contract for forthcoming proposal
  verification. This introduces no verifier, public package export, or runtime
  integration.
- 4f46119: Atomically claim proposal runs so concurrent deliveries do not repeat model work or credit debits. Lazily fail running jobs after 15 minutes from their start, preserve terminal states against late executors, and allow a fresh run without expiring queued work.

  Timeout updates also terminalize the run sheet atomically: running steps become failed with timeout details and completion timestamps, waiting steps are skipped, and completed step metadata and ordering remain unchanged.

  Restrict external admission/preparation and worker failure hooks to atomically failing unclaimed queued runs. They cannot cancel another delivery's running claim; the owning executor records its own failure, and orphaned running work expires after 15 minutes.

  Pass the finalization executor as the required second argument to `ProposalPorts.debitCredits`. The app meter now uses it for every credit query, including account provisioning, grants, ledger entries, and daily usage, so production metering and run completion commit or roll back together without acquiring another pool connection. Genuinely external credit sinks remain outside Postgres rollback guarantees.

- 9783fe1: Keep proposal generation within the stored run writer's current document scope.
  Inline and worker execution resolve active membership at execution time; a worker
  event cannot substitute a more privileged writer. Scope resolution failures do
  not fall back to workspace-wide access.

  Preserve AI-allowance admission and usage attribution when entering the current
  workspace model scope. Both document access and AI usage resolve to the stored
  writer; changing a worker event's user ID cannot redirect either.

  Require explicit document scope for run contexts, draft inputs, retrieval and
  organisation-profile loading. Filter profile provenance and library answers to
  readable same-workspace sources, check stored request sources, and refuse
  rewrite/review reuse of drafts backed by inaccessible evidence or saved answers.
  Rewrite and review continue to use existing evidence without fresh retrieval.

  Persist complete draft dependencies, including uncited retrieval and quoteless
  profile inputs. Preserve them through rewrites and manual edits; legacy generated
  prose without proof requires a redraft under constrained scopes.

  Store durable library-source snapshots in the existing evidence JSONB, with
  explicit provenance for new manual answers. Legacy evidence arrays remain
  readable/editable but are excluded from generation until replaced by a proven
  snapshot or an explicitly new manual entry. No SQL migration is required.

  Clearing text removes citation and gap annotations, not its source provenance.
  This prevents both false source attribution and accidental declassification when
  the author restores or replaces the text.

- 2794a51: A Prospects run files a company under the area its own listing names, and the
  fit check after research asks about every area of the run.
  - On a segment with two areas in one country (Oslo and Bergen, say) every
    company was filed under the first: `pickTerritory` took the first of the
    run's areas in the company's country. A company in Bergen was then asked
    about as "in Oslo?" by the fit check after research, which turns away a
    company placed elsewhere; its score gave 0 of 20 for area and carried the
    flag "outside the segment's area"; and its research looked for places
    around Oslo.
  - `territoryOfListing` (`./locate`) now picks the area. The listing's country
    and city decide when they say; when they do not, a city or region of the
    run's that the company's name or description names does (a company found by
    another area's search has its own city in its description and nowhere else).
    A city goes before the whole country around it, fields before words, and
    among equals the first area in the run's order. A listing that names none of
    the run's areas is filed as before: the first area in its country, else the
    first. The area a company is filed under gives it its area score and is where
    research looks for its places.
  - The fit check after research names every area of the run, as the look at the
    listings does, whatever area the company is filed under: research may place
    it in another of them, a listing may name none, and a lead keeps the area an
    earlier run gave it. It still asks about the one kind of buyer the company
    was filed as.
  - `researchVerdictKey` takes the areas that check named (`territories`) in
    place of the relationship's one area (`territory`); `enrichCandidate` works
    them out once, for the check and for the key. On a run for one kind of buyer
    the check after research asks the run's own question, so its verdict, yes or
    no, is kept under the run's key and the next run starts from it. On a run for
    several kinds a no stays under the narrower question's key.

  A lead that an earlier run filed keeps its area: a run leaves an existing
  relationship as it is. No schema change.

- 797deff: The Prospects fit checks fail closed.
  - The listing check asks once more about candidates missing from an answer.
    Any still unjudged are not kept: they are reported in `unanswered` and the
    round stops with `UnansweredFitCheckError`, which the run shows as
    incomplete. Candidates go to the model as JSON, without email addresses or
    phone numbers.
  - The check after research also asks once more. A company still without a
    verdict carries the risk flag "fit not checked after research"
    (`FIT_NOT_CHECKED_FLAG`), and the run summary counts it in
    `fitUncheckedAfterResearch` and is marked degraded.

- 3fffb47: Keyless runs read five companies at once instead of one after another, through
  a new optional `enrichConcurrency` on `DistributionPorts`. Each company's own
  site is still read one page at a time. Fixture runs and the worker's durable
  job are unchanged.
- 64bb234: Rename `@launchstack/search` to `@launchstack/retrieval` and consolidate
  every retrieval algorithm and tool into it, organized as one documented
  folder per algorithm: `algorithms/{bm25,vector,fusion,ensemble,rlm,graph,
reranking}` and `tools/{citation-builder,grounded-retrieval,rag-search-tool,
rlm-search}`. The RLM, graph, and ensemble retrievers move in from apps/web;
  the predictive-analysis ANN strategies become named modules behind the
  vector retriever; grounded-retrieval moves over from `@launchstack/tools`
  (a re-export keeps the old path). The `RagPort` contract is unchanged; the
  ensemble's env reads become `configureEnsemble()` injected by the
  composition root; old subpaths (`./retrievers`, `./reranking`,
  `./citation-builder`) survive one release as aliases. The old package name
  is lint-banned alongside the ADR-008 legacy names.
- 614e7d8: A scenario's subject can now be a few paragraphs (a plan, its actions and the
  current cases) without every turn repeating it. `buildBriefRequest` asks a
  subject longer than `TURN_SUBJECT_CHARS` (600) to be restated in at most 90
  words, `parseBrief` returns it as `Brief.situation`, and `turnSituation`
  picks what turns read: undefined for a short subject, else the restatement,
  else the subject's first 600 characters. `createWorld` takes it as
  `situation`, and `personaSystem` reads `World.situation` before
  `World.subject`; the brief, cast and report still read the whole subject.
  The pipelines brief schema gains `situation`, and runs pass the restatement
  into the world.
- 25c9232: Scenario crowds now behave like careful buyers. Every persona has a wallet
  (`currentSolution`, `budget`, `buyingRole`, `switchingCost`, `objection`), and
  a cast asks for a starting mix of stances (`REALISTIC_MIX`, 35% against);
  `skepticShortfall`, `seatsToRecast` and `fillSeats` let a host recast the
  missing skeptics when a cast comes back too warm, which scenario runs now do
  once (post tests, whose audience follows the brand, aim for 20% against). Turns weigh cost,
  switching and proof, and return `convincedBy`, `wouldPay` and `objection`.
  `runRound` applies `guardStance`: a stance moves at most
  `SimulationConfig.maxStanceStep` (1) per round, and a move toward the subject
  needs `convincedBy` to name a post from the agent's feed
  (`warmingNeedsReason`). Round summaries count `wouldPayCounts`, and the
  report and interviews read would-pay and objections. The pipelines' zod reply
  schemas mirror the new fields, with a test that they match the engine's.
- 108c0d2: Workspace search and the company profile wait less and repeat less work, with
  the same results.
  - Retrieval: `ChunkBM25Retriever` scores without a RegExp per term per chunk.
    The company, multi-document and single-document searches start
    their vector and facts legs before the lexical corpus loads, and company
    search loads its corpus once. The `load*Corpus` loaders keep each corpus
    between searches while its fingerprint (per file: version, title, folder,
    chunk count, highest chunk id, bytes of text) matches; a search with nothing
    kept loads at once and fingerprints the rows it read. `forgetKeptCorpora()`
    drops them.
  - Pipelines: the company profile's rebuild and per-upload refresh find stale
    sources with one query (`listSourceStates`: each source row and its current
    chunk count) and read only those; `listDocumentSources` lists the
    workspace's files with their source rows in one query.

- 4ae2669: Weekly-review validation checks numbers against the sources a claim cites.
  `weeklyReviewUngroundedNumbers` compares each number in a fact, conflict or
  key figure with the numbers its cited sources state, by magnitude ($9.9M =
  9,900,000). An unstated number fails with the new recoverable rule code
  `ungrounded_number`, and the deterministic fit drops those items. A fact or
  conflict citing an unknown source is dropped (`claim_citation_invalid`)
  instead of being kept on its remaining refs.
- 3098860: `sourceKindOf` recognises a saved web page by its `ocrMetadata.kind = "website"`
  marker. Stored creation keys are hashed, so the `website:`/`crawl:` prefix
  check never matched and website sources were sorted as "other".
- Updated dependencies [862fabc]
- Updated dependencies [47f1803]
- Updated dependencies [eb91aa7]
- Updated dependencies [fafd939]
- Updated dependencies [c8750e4]
- Updated dependencies [8094571]
- Updated dependencies [1237451]
- Updated dependencies [6988784]
- Updated dependencies [ed08feb]
- Updated dependencies [e272f4a]
- Updated dependencies [9b0620b]
- Updated dependencies [3a4d012]
- Updated dependencies [2c09443]
- Updated dependencies [bb64f34]
- Updated dependencies [1348cdb]
- Updated dependencies [47f1803]
- Updated dependencies [ee41d64]
- Updated dependencies [bdabd2e]
- Updated dependencies [ba11446]
- Updated dependencies [7e1ab83]
- Updated dependencies [fc83cb5]
- Updated dependencies [47f1803]
- Updated dependencies [48a00a6]
- Updated dependencies [290483e]
- Updated dependencies [71ebd20]
- Updated dependencies [4d49868]
- Updated dependencies [8d8b82a]
- Updated dependencies [8e2e7cc]
- Updated dependencies [64bb234]
- Updated dependencies [614e7d8]
- Updated dependencies [25c9232]
- Updated dependencies [b08dc2a]
- Updated dependencies [5a701e4]
- Updated dependencies [108c0d2]
- Updated dependencies [b71b451]
- Updated dependencies [49a4fa5]
- Updated dependencies [20b85c7]
- Updated dependencies [47f1803]
- Updated dependencies [bbb6f8b]
- Updated dependencies [52bab9f]
- Updated dependencies [f2ac582]
  - @launchstack/llm@0.2.0
  - @launchstack/conversion@0.2.0
  - @launchstack/tools@0.2.0
  - @launchstack/store@0.2.0
  - @launchstack/orchestration@0.2.0
  - @launchstack/runtime@0.2.0
  - @launchstack/indexing@0.2.0
  - @launchstack/retrieval@0.2.0
  - @launchstack/editing@0.2.0
  - @launchstack/engine@0.2.0
  - @launchstack/simulation@0.2.0
