<div align="center">

# Development and Learning Roadmap

Status: draft plan. Progress is measured by verified capabilities and understanding, not by dates.

</div>

## 1. Strategy

Build one reliable vertical slice before widening scope:

React Native input, Node.js API, validated command, PostgreSQL transaction, correct dashboard read.

Then add event-based reactions, first in process for learning, then durable. Introduce an external broker and Kubernetes only after the simpler design's limits are visible.

**Releases:** v0.1 is milestones M0 to M6. M7 and later are later releases. Login is a separate milestone, not numbered, built on branch `authentication`; the gaps in section 8 still stand between it and any real financial data or online hosting.

## 2. Milestones

### M0. Repository and product foundation

**Deliverables**
- GitHub repository, README, `.gitignore`, MIT licence, contributor workflow.
- The design docs in `docs/`, and ADRs as decisions are made.
- npm workspaces monorepo, strict TypeScript defaults, formatting, test runner, basic GitHub Actions.
- Synthetic-only sample data and a `.env.example` without secrets.

**Learn:** monorepo vs multi-repo, dependency isolation, reproducible builds, ADRs.

**Exit:** a fresh clone installs and tests; docs are navigable; no credentials committed.

### M1. Backend HTTP foundation

**Deliverables**
- Minimal Node.js + TypeScript server on plain `node:http` with Zod validation.
- Health endpoint, request validation, structured errors, correlation IDs, tests.
- Clear separation of route handler, application service, domain logic and repository.

**Learn:** Node runtime and event loop basics, async I/O, TypeScript types vs runtime checks, request lifecycle, error propagation.

**Exit:** tests cover valid and invalid requests; shutdown closes resources cleanly.

### M2. PostgreSQL and financial invariants

**Deliverables**
- Reproducible local PostgreSQL, migrations, seeded synthetic fixtures.
- Account and income/expense models using positive whole-paise amounts (`BIGINT`, INR only).
- Correction of a wrong amount, date or account by void and replace.
- Transaction listing, balances and monthly summaries.
- Integration tests for ownership, dates, amounts and consistency.

**Learn:** ACID transactions, constraints, indexing, migrations, isolation, basic idempotency.

**Exit:** summaries reconcile with the ledger; repeated commands cannot silently double-post.

### M3. Mobile-to-backend vertical slice

**Deliverables**
- React Native + Expo app (if chosen): account list, transaction entry, history, monthly overview.
- One built-in test user, local only. Real login is a separate milestone before any hosted or real-user exposure.
- Loading, error and empty states; secure API configuration.

**Learn:** client/server contracts, mobile state, network failure and retries, device security basics.

**Exit:** an end-to-end test records one transaction and displays it accurately.

### M4. Import and data integrity

**Deliverables**
- The FinOSA CSV template (date, description, amount, direction, optional reference; at most 1,000 rows and 1 MB) with preview, validation and user confirmation.
- Duplicate review, import-batch tracking, safe commit, and reconciliation as a balance check: the balance on a statement date, worked out from the records, compared with the statement's closing balance.
- Transfers as two atomically linked transactions. Correcting or voiding a transfer, and marking an imported row as a transfer, are deferred.

**Learn:** parsing vs normalization, idempotency keys, transaction boundaries, partial failure.

**Exit:** importing the same file twice never silently doubles totals; legitimate look-alike expenses can be kept on purpose.

### M5. EDA fundamentals (built, merged)

**Deliverables**
- Event contract for `transaction.recorded.v1` and a local subscriber.
- Tests for publisher/consumer flow and failure modes.
- One small derived reaction, such as cache invalidation or an audit metric.

**Learn:** commands vs events, producer and consumer, coupling, process-local delivery limits.

**Exit:** can explain exactly which crashes lose an in-memory event, and why that is not enough for financial workflows.

### M6. Durable EDA and worker (built, merged)

**Deliverables**
- Transactional outbox written atomically with domain facts.
- Background worker, retry policy, idempotent consumer, processed-event tracking.
- Rebuildable projection, backlog metrics, failure-injection tests.

**Learn:** the dual-write problem, at-least-once delivery, retries, idempotency, eventual consistency, ordering and replay.

**Exit:** crash, retry and replay drills pass without corrupting financial totals.

### M7. First useful intelligence (in progress)

**Deliverables**
- A rule-based categorization suggestion or recurring-transaction detector.
- Human review and correction, with confidence and justification recorded.
- Tests on synthetic labeled examples and a basic quality measure.
- The Python ML service in `ml/`, called by the worker after `transaction.recorded.v1` (needs M6). Design in [AI and ML Design](07-ai-ml-design.md).

**Built (branch `intelligence`):** rule-based category suggestions, with a table, a worker consumer and routes to list, accept, correct and dismiss; repeating-payment detection, with a payee key computed by the database, a Python 3.12 service in `ml/`, a worker consumer, a candidates table and routes to list, confirm and dismiss. Details in [AI and ML Design](07-ai-ml-design.md), sections 11 and 12. The app shows both on their own screens, reached from cards on Overview that appear only when something is waiting: category guesses (accept, change or dismiss) and repeating payments (confirm or dismiss, with the confirmed ones listed below). They were checked in the browser build against the real API, worker and Python service, not on a phone. **Not built:** a learned model.

**Learn:** separating probabilistic inference from deterministic financial computation, event-triggered processing, measuring quality.

**Exit:** suggestions are visibly distinct from facts; false positives can be corrected safely.

### Login (built on branch `authentication`)

**Deliverables**
- Sign up, sign in, sign out and a profile route, with Argon2id password hashes and server sessions that store only a hash of the token (ADR 0007).
- Every route needs a signed-in user unless marked public; a second real user cannot reach the first one's data in any module.
- Rate limits on failed sign-ins, CORS for listed origins, a shared secret between the worker and the Python service, and a refusal to create the development user in production.
- Sign-in and sign-up on the phone, with the token in secure device storage and the app's cache emptied on sign-out.

**Built:** the tables `sessions` and `login_attempts`; `modules/auth`; the `public` flag on routes and `requireSession`; the settings `TRUSTED_PROXY_HOPS`, `ALLOWED_ORIGINS` and `ML_SHARED_SECRET`; the phone's `auth` folder and sign-in screen. Checked by 725 API tests, 45 Python tests and 111 phone tests, plus a browser run of the web build against the real API. A review of the whole branch found a race in the rate limit (parallel requests all passed the count before any was recorded) and uncounted sign-ups; both are fixed.

**Learn:** storing passwords and tokens safely, why a protected-by-default design fails safe, how a proxy changes what the server can trust, and mutation checking: deleting each user condition in turn showed which queries no test protected.

**Exit:** met for the code. Hosting and real data wait for the gaps in section 8.

### M8. Messaging comparison (built on branch `messaging-broker`)

**Deliverables**
- Choose RabbitMQ or Kafka using a written evaluation matrix.
- A broker adapter behind the existing publisher/consumer contract.
- Tests for retries, ordering, duplicate delivery, broker outage and worker scaling.

**Built:** Kafka chosen in [ADR 0006](adr/0006-kafka-event-backbone.md); a relay that publishes outbox rows to one topic keyed by account id; three consumer groups with their own retry and dead-letter topics; `npm run dlt` to list and replay dead letters; a local Kafka and a setup container in `infra/compose.yaml`. The table worker and its crash drill were removed. Details and what was checked: [Event-Driven Design](05-event-driven-design.md), section 20.

**Not built:** a measured throughput, a multi-node broker, a drill that makes the relay publish an event twice, and alerts on lag or dead letters. A crash drill with real processes exists: `npm run drill:kafka`.

**Learn:** broker topology, acknowledgements, consumer groups and queues, backpressure, delivery semantics.

**Exit:** the broker adds measurable or educational value; failure behavior is documented. Met for the code, the tests and the crash drill listed in doc 05 section 20.

### M9. Containers, Kubernetes, operations

**Deliverables**
- Container images for the API, the relay and the consumers; a Docker Compose stack.
- Local Kubernetes manifests (Helm later), health and readiness checks, a rehearsed rolling deploy.
- Logs, metrics, resource limits, graceful shutdown, a database secrets strategy.

**Learn:** pods, deployments, services, config and secrets, scaling, persistent dependencies, rollout and rollback.

**Exit:** deploy, and recover from a worker restart, with no lost committed data and no silently duplicated processing.

### M10. Agentic financial assistance (later)

**Deliverables**
- Read-only natural-language questions grounded in validated tool outputs.
- Explicit provenance, boundaries, an evaluation set and tests for made-up answers.
- Rule-based affordability checks with labeled assumptions, if pursued.

**Learn:** tool boundaries, agent orchestration, retrieval from structured data, evaluation, safe action design.

**Exit:** no fabricated balances; the model cannot start payments or change financial truth without an explicit approved workflow.

## 3. GitHub workflow

**Labels:** `type:feature`, `type:bug`, `type:docs`, `type:test`, `area:api`, `area:mobile`, `area:data`, `area:events`, `area:infra`, `priority:p0`, `priority:p1`, `good-first-issue`.

**Branching and review**
- Protect `main` once CI exists. Use short-lived branches and pull requests, even when working alone.
- Each PR states why, what changed, how it was tested, and any data or migration impact.
- Keep commits small. Never commit secrets or real financial data.

**CI (planned, not set up yet):** install, typecheck, lint, unit tests, database integration tests, build. Add secret scanning and dependency updates when the workflow settles.

## 4. Definition of done for a feature

- Behavior and edge cases are written down.
- Validation and authorization are considered.
- Money math, duplicates and race conditions are tested where relevant.
- Structured errors and observability are in place.
- Docs and ADRs are updated if a design choice changed.
- A manual check or integration test demonstrates the full flow.

## 5. Learning checkpoints

Answer from first principles before moving on:

| Milestone | Question |
|---|---|
| M1 | What happens between an HTTP request reaching Node and the response leaving? |
| M2 | Why is a database transaction different from a transaction record? |
| M3 | Why must the server distrust values sent by the mobile app? |
| M4 | Why can identical descriptions and amounts be two real expenses? |
| M5 | Why can an event listener succeed and still lose work? |
| M6 | Why does the outbox still need idempotent consumers? |
| M8 | What changes when consumers run on different machines? |
| M9 | What does Kubernetes restart, and what does it not make durable? |
| M10 | Which financial outputs must never be computed by a generative model? |

## 6. Scope gates

- **AI:** blocked until v0.1 records and reports are correct.
- **Microservices:** blocked until independent scaling or deployment is needed.
- **Kafka and Kubernetes:** optional learning milestones after a reliable local worker.
- **Real financial data:** blocked until authentication, privacy, retention and a basic threat model exist. One exception: the owner's own bank statement, kept in a git-ignored private folder, used only on the owner's machine with a local database, no hosting and no outside AI service.
- **Docs:** update them as decisions are made. Do not invent implementation detail to fill pages.

## 7. Next actions

1. Login is built on branch `authentication` and needs review and a pull request. M7 is merged (PR 8); a learned model remains.
2. Before any real data or hosting: the security gaps in section 8 (a phone run, TLS, cleanup of old sessions and login attempts, the app lock and sign-out of every device), then backups and CI.

## 8. Known gaps

Recorded so that a later session can pick them up. Last updated 2026-12-13, after the login work on branch `authentication`. A gap is something we know is missing or weak; nothing here blocks the next milestone unless it says so. "Not checked" means I did not verify the claim, only recorded it.

### Security and access

| Gap | Why it matters | To close it |
|---|---|---|
| **Built (login milestone):** a user per request, Argon2id password hashes, server sessions, rate limits on failed sign-ins, and a test with a real second user in every module. Every query was read for the user condition and none was missing. The suggestion "claim" update keeps a user condition that no test can tell apart from its absence, because the row was already matched by user a few lines earlier. | The old gap (one fixed user) is closed. The worker's event handlers were read but not tested with a second user, and no mutation run touched them. | Add a second-user test for each handler. |
| The worker sends a shared secret to the Python service, but the traffic is not encrypted, and the two programs have never run together with the secret end to end (the worker side is tested against a fake, the Python side by hand). | Fine on one machine or a private network. Across hosts, anyone who can read the traffic can read the secret and the payments. | TLS between them, or keep them on a private network; run both together once. |
| Transaction dates and amounts are sent to the Python service. | Doc 07 section 1 limits what may leave the system. Today the service runs on the same machine; a hosted or third-party service would be a data-sharing decision. | Decide where the service may run before hosting; keep payee text out of the request (it already is). |
| Rate limits cover only sign-in and sign-up tries: 5 per email in 2 minutes and 20 per address in 5 minutes. Both numbers are placeholders. | Other routes are unlimited. An attacker who knows an email can keep that person locked out by repeating bad tries (a deliberate choice: a correct password is blocked too, so a guesser learns nothing). A new account leaves one row behind, so that email has one try fewer for 2 minutes. The setting `TRUSTED_PROXY_HOPS` must match the real number of proxies: too low and everyone shares one limit, too high and the caller can fake an address; when the header has fewer entries than the setting, the proxy's own address is used and nothing warns. Not tried behind a real proxy. | Limits at the edge or in the HTTP layer; tune the numbers; set `TRUSTED_PROXY_HOPS` at hosting time, test it, and log the short-header case. |
| A login lasts at most 30 days unused and 90 days in total, so a person is asked to sign in again at least every 90 days. Many apps instead keep you signed in until you sign out. | A deliberate, safer default. The longer a copied token lives, the longer a thief can use it, and the industry standard for a long login is short-lived tokens that are swapped for new ones on every use, so a copy gets noticed (RFC 9700 section 2.2.2). Payment apps such as Google Pay, PhonePe and Paytm feel permanently signed in, but their safety comes from other layers: a binding to one phone and SIM, a PIN checked by the bank for every payment, and an optional fingerprint or face lock when opening the app. Their session lengths are not published, so this is not a comparison of lengths. | Move to a rolling login (ends on sign-out or after about 180 days unused, no total limit) only after the app lock and the sign-out of every device below exist. At hosting time, consider short-lived tokens with rotating replacements. |
| No app lock: anyone holding an unlocked phone can open the app. | A forever-login without it would be weaker than the payment apps. | Ask for the phone's fingerprint, face or PIN when the app opens (`expo-local-authentication`). |
| No way to end a session on another device: sign-out ends only the session on the phone in hand. | A lost phone stays signed in until its session expires. | A "sign out everywhere" action, a list of signed-in devices, and ending every session when a password changes (there is no password change yet). |
| Expired sessions and old rows in `login_attempts` are never deleted. | Unused space only: an expired session cannot be used. It grows without limit. | A scheduled cleanup, chosen with the hosting platform: a timer in the worker, a database job extension, or the platform's scheduler. A delete on every sign-in was rejected as only a stopgap. |
| No email verification, forgot-password or change-password. Sign-up answers "already registered", which tells a stranger which emails have accounts. | A forgotten password locks a person out for good, and the email list can be probed (slowed by the rate limit, not stopped). | An email-sending service, then verification and reset; the reset ends every session. |
| Passwords are checked for length only (12 to 128 characters). Common or leaked passwords are not rejected. | A weak but long password is accepted. | Reject passwords found in a leaked-password list. |
| The Argon2id settings are the OWASP minimum (19 MiB, 2 passes), measured at about 80 ms on this laptop. | Hosting hardware may allow stronger settings, or may make 80 ms slower under load. | Measure on the host and raise the settings; old hashes still work because each carries its settings. |
| `db:seed` refuses to run only when `NODE_ENV` is `production`. | A hosted copy that forgets to set it could create the development user (which still has no password, so nobody could sign in as it). | Set `NODE_ENV=production` on every hosted environment; consider not shipping the seed at all. |
| Data created before login belongs to the stand-in user, which has no login (found in review). Signing up makes an empty account, so earlier local accounts and transactions cannot be opened through the API. | Only matters for a developer's local database. Nothing was moved or tried. | Re-enter or re-import the data, or move the rows with an SQL update of `user_id`, which the lowercase and both-or-neither rules do not stop. |
| The phone's token storage was checked with a mock and in the web build (memory only), never on a phone or in Expo Go. On web a reload signs out. | The real keychain path is unverified. | Include sign-in in the phone run. |

### Operations and delivery

| Gap | Why it matters | To close it |
|---|---|---|
| No CI. The Python service also has no tests in CI and no linter. | Nothing runs the 725 API tests, the 111 phone tests or the 45 Python tests on a pull request; merges rely on a person remembering. | A GitHub Actions workflow for typecheck, API tests (with a Postgres service) and `uv run pytest`; pick a Python linter such as ruff. |
| No backup and restore plan for the database. | Needed before real data. | Scheduled dumps, a tested restore, a retention rule. |
| The Python service has no container, health route, metrics or start script. | It is started by hand, and nothing says whether it is up. | M9: a container, a health route, the compose or cluster entry. |
| No alerting. The backlog, quarantined events and ML failures are only logged. | A stuck event or a down service is noticed only by reading logs. | Alerts on backlog age, the quarantine count and repeated retries. |
| No metrics or tracing across Node and Python. | A slow or failing call cannot be followed from the event to the service. | A request or event id passed to the service and logged on both sides. |
| Connection poolers unverified. The wake-up listener needs a direct database connection. | Behind PgBouncer the listener may not work. | Test with a pooler, or document a direct connection for the worker. |
| After a payee-cleaning rule change, existing repeating-payment candidates are not re-keyed: a payee whose key changed gets a second candidate, and a dismissed one can reappear (doc 05, section 19, step 4). Found in review, not tested. | Duplicate or resurfaced suggestions after a rule change. | Re-key candidates in the backfill, merging duplicates and keeping the user's answer. |
| **Fixed (doc 05, section 19):** a rule change used to rewrite the whole table (219 s with reads and writes blocked at 10.6 million rows). The key is now a plain column kept by a trigger; a rule change is an instant function swap plus a batched backfill (356 s for 1.25 million changed rows, edits at p99 18 ms). Open points: one edit waited 2.0 s during the backfill (cause not found), dead rows add about 11% table size until vacuum, and keys are mixed until the backfill finishes. | The ledger stays usable during a rule change, but the detector may split a payee until the backfill ends. | Find the 2.0 s stall; try smaller batches; run vacuum after a backfill. |
| No dependency vulnerability scanning for npm or Python. | Known flaws would go unnoticed. | A scheduled audit in CI. |
| Doc 07 section 3 says FastAPI advises pinning exact versions. I could not confirm that on FastAPI's own site; the lock file pins them regardless. | A claim in the docs that may be wrong. | Check FastAPI's versioning page and correct or cite it. |

### Data quality and correctness

| Gap | Why it matters | To close it |
|---|---|---|
| The `merchant` column is never filled by any code, and the CSV has no merchant column. | The category rules' "merchant match, confidence 0.9" can never fire, so every real suggestion has confidence 0.6 and a "description contains" reason. | Fill `merchant` on import and entry, or remove the column and the merchant path. |
| The payee key is crude. Free text after a UPI id stays in the key (`swiggy dinner` and `swiggy lunch` differ); Hindi and other Indian-script text is split at vowel signs; text glued together is missed; the city and payment-method word list is short and India-specific; one app-store merchant name hides many subscriptions. | Payees that should group do not, and rarely, different words could merge. Found by probing the database, not by real statements. | Test on real statement text, grow the word list, handle scripts, and let a user merge or split payees. |
| The detector knows only weekly and monthly rhythms, and every gap must fit. | One skipped month hides a real subscription. Fortnightly, quarterly and yearly payments are never found. A price rise over 10% breaks the pattern. Two payments on one day break it. | Allow a missing gap, add rhythms, handle price steps, collapse same-day payments. |
| The next expected date adds the middle gap in days. | A payment due on the 14th is predicted as the 13th some months. | Step by calendar month for monthly rhythms. |
| A cancelled subscription keeps a predicted next date. | The list shows a payment that will never come. | Compare the next date with today and hide or flag stale candidates. |
| A pending candidate is not withdrawn when its pattern later breaks. A confirmed one cannot be un-confirmed. A dismissed one cannot be restored. | The user cannot correct a mistaken answer, and a dead pattern stays. | Withdraw or flag pending ones, add undo routes. |
| A transaction the user categorizes by hand leaves its category suggestion pending forever (hidden from the list). | Any accept-rate measure must ignore these or it will be wrong. | Resolve the suggestion as "set by hand" when a category is set. |
| The threshold of three payments is written in both the TypeScript consumer and the Python detector and must be kept equal by hand. | The two can drift without any test failing. | One source of truth, or a contract test that starts the real service. |
| Message shapes between Node and Python are checked by a hand-written Zod schema, not generated from the service's OpenAPI description (doc 07 section 7). | A changed field fails at run time and quarantines events, not at build time. | Generate types when the service has several endpoints. |
| All confidence numbers, gap ranges and the 10% tolerance are my placeholders. The labeled examples were written by the same person who wrote the rules. | Scores say the rules match the author's expectations, not that they work on real statements. | Evaluate on a held-back set of real, anonymized statements, with the owner's own data kept private as doc 07 section 5 allows. |
| No report of how many suggestions are accepted unchanged or how many candidates are confirmed. | Doc 07 section 9's quality measures cannot be read off. | A query or script over the two tables. |
| **Measured:** the suggestion list for a user with 10,000 pending takes 109 ms to the p50 and 172 ms to the p95, because it sorts by a date held on another table with no supporting index. The candidate list took 18 ms for the same backlog. | A long backlog makes the list noticeably slow, and it grows with the backlog. | Keep the transaction date on the suggestion row, or index for the order. |
| Lists of suggestions and of candidates show at most 100, with no paging. | A user with a long backlog cannot see the rest until they resolve some. | A cursor, as the transaction list has. |
| Suggestion and candidate rows are never pruned. | Tables grow forever. | A retention rule, once accuracy history is no longer needed. |

### Scale and performance

| Gap | Why it matters | To close it |
|---|---|---|
| Timings in doc 05 (including the 10.6 million row scale check in section 18) all come from one laptop with a warm cache, invented data, one run each and no network latency. | Real latencies and throughput are unknown. | Repeat the benchmarks on the target hosting. |
| Poll interval, lease, retry delays, batch size, the 7-day retention, the 5 second ML timeout and the 12-month window are placeholders. | They may be wrong under real traffic. | Tune with real traffic. |
| Every recorded transaction with a payee key causes extra database reads, and a call to the Python service once the payee has three payments. An import makes one call per such payee, one after another. **Measured: the repeat step adds about 7.6 ms an event, mostly database round trips; a 1,000-payee import took 2.8 s against a 30 s lease.** | Fine at the current 1,000-row import cap; a larger cap or many more round trips would need work. | Fewer round trips per event, a batch endpoint, or parallel calls if the cap rises. |
| **Measured:** four workers handled 135 events per second against 56 for one, 2.4 times, not 4 times. The cause was not found; database contention is only a guess. | Adding workers helps less than expected, so capacity planning from one worker overstates what four give. | Find the shared limit (database waits, locks, the claim query) before adding more workers. |
| The payee-key index is 777 MB on a 1,742 MB table (about 19% more storage), and the new column and index must be written on every insert. | A real storage and write cost of the design, found at scale. | Keep the index partial and narrow, and revisit if storage or write cost matters. |
| The scale check never ran cold-cache, never ran the API and the worker together, never repeated a run, and used invented data. | The numbers may be better than a cold, busy system would give. | Repeat on a machine whose memory is smaller than the data, with API load running, several times. |
| **Fixed in M8:** a failing consumer used to quarantine the event for every consumer. Each consumer now has its own group, retry topics and dead-letter topic. Open: nothing alerts on a growing dead-letter topic, and a replay copies every dead letter of that consumer. | A dead letter waits unseen until someone runs `npm run dlt`. | Alert on dead-letter counts and consumer lag. |
| The Kafka crash drill never made the relay publish an event twice, and its speed figures (6,000 events handled in about 70 s with three consumer processes) are single runs with an unexplained gap between recording and handling. | The duplicate case rests on the consumers' inbox check and its unit tests, not on a real crash. | Find why handling lags recording, and force the crash between Kafka's confirmation and the delivered mark. |
| A Kafka send can wait up to the client's delivery timeout (5 minutes by default) during an outage, longer than the 30 second outbox lease. With one relay this only delays events. A second relay started by mistake could claim the same row and publish it twice. | A broker outage stalls the relay for minutes, and the single-relay rule matters more. | Set the producer's delivery timeout below the lease, and test an outage longer than it. |
| The Kafka setup is one node with replication factor 1, and the retry waits, partition counts and relay capacity are starting values. | A broker failure would lose data in this setup. | Choose node count, replication and retention at hosting time, and measure the relay. |
| Only one relay process may publish from the outbox to Kafka, so events of one account keep their order (ADR 0006). Its capacity is unmeasured. | The relay's throughput and a restart's delay bound how fast events reach Kafka. | Measure it. Past its limit, split the outbox by account hash with one relay per slice. |

### The mobile app and older small items

| Gap | Why it matters | To close it |
|---|---|---|
| The app has not run on a phone against the real backend since M4. | Everything since is checked only by tests and by hand over HTTP. | Run it on a phone and fix what breaks. |
| The two M7 screens were checked only in the browser build (phone-sized window) with the real stack, never on a phone. Touch behaviour, sheet gestures and fonts on a device are unverified. | A device may show problems the browser did not. | Include them in the phone run. |
| A repeating payment's label is the raw text of its latest payment, for example `NETFLIX COM 1188 PUNE` with a store number and a city. | The name shown to the user is untidy and can change from month to month. | Show a cleaned name, or the most common text. |
| A repeating payment's "next about" date can already be in the past (a confirmed payment due on 3 Dec still said so on 10 Dec). | The screen shows a due date that has passed with no sign that a payment is overdue. | Decide what an overdue payment should say. |
| A confirmed repeating payment cannot be taken back, and a dismissed one is never shown again. The Overview cards count at most 100, because the lists stop there. | A wrong tap cannot be undone from the app. | Add an undo, and a paged list. |
| The web build is a checking tool only. The API now answers browsers from origins listed in `ALLOWED_ORIGINS` (empty by default), and the token stays in memory on web. | Only matters if the web build is ever used for real: it would need a decision on storing the token. | Decide whether to support the web build. |
| Older small items from earlier sessions, **not rechecked now**: Add-transaction as the first route cannot close after saving; Overview requests the summary when there are no accounts; unknown whether React Native's `fetch` honours `AbortSignal`; the 14-digit cap in `shared/money.ts` is unconfirmed; the module-boundary checker is not built; account rename, archive and delete are deferred. | Each is small but unverified. | Check each, then fix or remove it from this list. |
