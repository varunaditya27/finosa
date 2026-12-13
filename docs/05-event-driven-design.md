<div align="center">

# Event-Driven Design

Status: learning and implementation blueprint. The aim is to learn event-driven design (EDA) through real financial workflows, without adding distributed infrastructure before it is useful.

</div>

## 1. Core idea

An **event** records something that already happened: `transaction.recorded.v1`. A **command** asks for work: `RecordTransaction`. A **query** asks for data: `GetMonthlySpending`.

The part that emits an event is the **producer**. Parts that react are **consumers**. A **message broker** can carry events between processes. Events loosen coupling and allow asynchronous work, but they bring delayed updates, duplicate delivery and retry handling.

## 2. Where events help

After a transaction is recorded, independent reactions may include:

- recompute a monthly-spending projection;
- suggest a category (built in M7);
- update recurring-payment candidates (built in M7);
- evaluate alert rules (later);
- generate a grounded insight (later).

Correctness checks, authorization and the core database write stay inside the command's own transaction. Never defer them to an event.

<p align="center">
  <img src="diagrams/event-flow.svg" alt="Flow from a write request through the transactions service to PostgreSQL, where the change and its outbox row are committed together; a separate relay claims the row and publishes it to Kafka, and three consumers (monthly totals, category suggestions and repeat payments) read the topic, the last of which asks a Python ML service; the relay sets aside events it cannot publish." width="100%">
</p>

## 3. Learning stages

**A. Event contracts.** Define event names and payloads, and test when events should be produced. A TypeScript type alone delivers nothing. *Built:* `transactions.events.ts` defines three events, and tests check when each one is written.

**B. In-process events.** Use an `EventEmitter` or a local dispatcher to see publish and subscribe mechanics. Its limits: a crash can lose the event, a listener can fail, and nothing is persisted or retried. Never treat an in-memory event as proof that a financial side effect happened. This stage is for learning only. *Built in M5, removed in M6* (section 14).

**C. Transactional outbox.** Insert the transaction and an outbox record in one PostgreSQL transaction. A separate worker polls unprocessed records and dispatches them after commit. This fixes the dual-write failure where the database commit succeeds but publishing fails. It does not give exactly-once processing. *Built in M6* (section 15).

**D. Consumer reliability.** Store the processed `event_id` per consumer and make changes idempotent. Retry transient failures with backoff, and quarantine events that keep failing (also called dead-lettering). Handle a crash after the consumer did its work but before it acknowledged. *Built in M6.*

**E. Broker.** Compare RabbitMQ and Kafka against actual needs: routing, throughput, replay, ordering, operating effort, cost. Add one only if it solves or teaches something that a database-backed worker cannot. *Not started (M8).*

**F. Observability.** Monitor outbox backlog, age of the oldest pending event, retry rate, poison messages, consumer lag and projection reconciliation. Then practice containerization and Kubernetes under a test workload. *Partly built:* backlog size and age are logged every minute and reconciliation is a command. Containers and Kubernetes come in M9.

## 4. Event catalog

| Event | Written when | Consumer | Status |
|---|---|---|---|
| `transaction.recorded.v1` | A new posted transaction is saved, including the replacement made by a correction | Monthly totals, category suggestions, repeating-payment detection | Built |
| `transaction.voided.v1` | A correction voids the original | Monthly totals | Built |
| `category.changed.v1` | A posted transaction's category is set | Monthly totals | Built |
| `import.completed.v1` | An import batch that kept at least one row is committed | Monthly totals, category suggestions, repeating-payment detection | Built: one event per batch, so a large import rebuilds each month once |
| `recurring.detected.v1` | A detector confirms a candidate | Notifications | Later |
| `budget.threshold-crossed.v1` | An evaluator detects a crossing | Alerting | Later |

Name events in the past tense. Each one states a committed business fact, not a wish for work.

Transfers write no event, because monthly totals leave transfers out. The first draft of this catalog had `transaction.updated.v1`. It is not used: the only in-place edit is a category change, which has its own event. A category change also writes an event when the category is set to the value it already had, because a missing event leaves stale totals for good while an extra one costs one rebuild.

## 5. Envelope and privacy

```ts
export type TransactionEventV1 = {
  eventId: string;                    // UUID; also the id of the outbox row
  eventType: 'transaction.recorded.v1' | 'transaction.voided.v1' | 'category.changed.v1';
  schemaVersion: 1;
  occurredAt: string;                 // ISO 8601 timestamp
  aggregateId: string;                // transaction ID
  payload: {
    transactionId: string;
    userId: string;
    accountId: string;
  };
};
```

The first draft also had `aggregateVersion` and `correlationId`. They are left out until a consumer needs ordering or tracing across a workflow. Consumers ignore fields they do not know, so both can be added later without breaking them.

Keep payloads minimal. An event points to a record, and consumers fetch more through authorized internal data access. User identifiers are sensitive metadata, so restrict event access and redact identifiers in logs. Do not publish raw bank statement rows, credentials or full descriptions by default.

Version event types explicitly, document which fields are required, and keep old consumers working or plan their migration.

## 6. What the outbox protects

| Failure | Without outbox | With same-transaction outbox |
|---|---|---|
| Database transaction rolls back | An event may be published for data that never existed | Neither the transaction nor the outbox row persists |
| Database commits, app crashes before publishing | The event can be lost for good | The outbox row survives for the worker |
| Worker publishes, then crashes before marking delivered | May resend | Still may resend, so the consumer must be idempotent |

The target guarantee is durable at-least-once delivery combined with idempotent processing. Exactly-once execution across unrelated systems is not available.

## 7. Outbox schema and worker

```text
outbox_events
  id UUID PRIMARY KEY            same as the event's eventId
  event_type TEXT
  aggregate_id UUID
  payload JSONB                  the whole event
  occurred_at TIMESTAMPTZ
  available_at TIMESTAMPTZ       not claimed before this time; moved later on a retry
  locked_until TIMESTAMPTZ NULL  the lease
  attempts INTEGER               counted when a row is claimed
  status outbox_status           pending / processing / delivered / quarantined
  last_error_code TEXT NULL      an error's class name, never its message
```

Worker algorithm, as built:

1. Claim a batch with one statement that selects due rows `FOR UPDATE SKIP LOCKED`, marks them processing, sets the lease and adds one to `attempts`. A processing row whose lease has run out belongs to a dead worker and is claimed again.
2. Deliver each event to the handler for its type. No database lock is held while the handler runs.
3. Mark the row delivered only after the handler succeeds.
4. On a failure, put the row back with a later `available_at`: a capped exponential wait with random jitter.
5. After the last allowed attempt, for an event type with no handler, or when a handler throws `PermanentFailure`, quarantine the row. Quarantined rows are kept and logged as a warning in the backlog report.

The lease and retry design covers worker crashes, so no row stays in `processing` for good.

## 8. Consumer idempotency

A consumer may see the same event more than once. Two common approaches, both used here:

- **Inbox table.** `UNIQUE (consumer_name, event_id)`, with the consumer's result and the processed marker written in the same database transaction.
- **Idempotent recompute.** Derive the projection from authoritative transaction state using stable identifiers, instead of adding `amount` each time a notification arrives.

Tests must show that replaying an event N times ends in the same state as processing it once. For external side effects such as push or email, use the provider's idempotency support or deduplication, and document the limits.

## 9. Ordering and replay

Do not assume a global event order. If order matters for an account or transaction, use an explicit aggregate version and make projection updates version-aware. Otherwise derive from authoritative state. Several workers can race.

If transactions can be edited or voided, a running `+amount` projection can go wrong. Prefer a per-transaction projection keyed by transaction ID, or rebuild totals from authoritative records. Replay means clearing and rebuilding derived projections. It never means re-applying the original ledger writes. FinOSA rebuilds the affected user, account and month from the ledger for every event, so order does not matter, and `rebuildAll` is the replay.

## 10. Failure drills

| Experiment | What it proves | How it is covered |
|---|---|---|
| Crash before database commit | No transaction and no outbox row | Tests: a failed outbox insert leaves no transaction, for recording and for corrections |
| Crash after database commit | The outbox row survives and is dispatched later | Drill: transactions recorded while the worker was off were all delivered later |
| Deliver twice | The consumer's outcome equals a single delivery | Tests: five deliveries leave the same table as one; the inbox skips a repeat |
| Kill the worker mid-processing | Lease and retry recovery works | Drill (2026-12-09, with the table worker, which M8 removed along with its script): one of six workers killed with SIGKILL, orphaned events claimed again after the lease. `npm run drill:kafka -- --kill consumer` does it for Kafka consumers (section 20) |
| Broker or consumer unavailable | Transaction capture keeps working and the outbox grows visibly within bounds | Drill with the worker off: 2,000 transactions accepted and the backlog visible. Nothing bounds the outbox if the worker stays down |
| Malformed event | Quarantined with safe error metadata, with no endless crash loop | Tests: `PermanentFailure` and an unknown event type are quarantined at once |
| Wake-up signal lost or the listener cut | Delivery still happens, only later | Tests: the worker delivers by polling when the listener cannot connect, and the listener reconnects after its connection is killed |
| Out-of-order updates | The projection stays correct or detects the missing version | Test: either order of two events gives the same totals |
| Replay all events | The rebuilt projection matches the authoritative totals | Tests: `rebuildAll` equals handling events one by one, and `findDifferences` finds nothing |

## 11. RabbitMQ or Kafka

| Question | RabbitMQ often fits | Kafka often fits |
|---|---|---|
| Task delivery and routing? | Strong candidate | Possible, different model |
| Long-lived event log and replay? | Less native | Strong candidate |
| High-volume ordered partitions? | Can be configured | Strong candidate |
| Simple for a solo MVP? | Still overhead | Usually more overhead |

Decided in M8: Kafka, with the outbox kept in front of it. See [ADR 0006](adr/0006-kafka-event-backbone.md) and section 20.

## 12. Folder boundaries

In the code, event contracts are in `modules/transactions/transactions.events.ts`, the outbox code is in `infrastructure/messaging/`, the monthly-totals consumer is in `modules/summaries/`, the category-suggestions consumer is in `modules/suggestions/`, the repeating-payment consumer is in `modules/recurring/`, and the worker is a second entry file, `apps/api/src/worker.ts`, not a separate `apps/worker` package.

<p align="center">
  <img src="diagrams/event-code-layout.svg" alt="Folders that hold event code: the transactions module defines events, the summaries, suggestions and recurring modules each hold a consumer, the messaging folder holds the outbox claim and retry loop and the Kafka relay, consumer and dead-letter code, relay.ts and consumers.ts start the two processes, and the separate ml folder holds the Python repeat detector." width="100%">
</p>

## 13. Definition of done

- Event contracts are documented and versioned. *Met* for the three events.
- The transaction and its outbox row are written atomically. *Met* for recording, corrections, category changes and import commits.
- Retries do not duplicate financial side effects. *Met:* the inbox skips repeats and rebuilding makes any repeat harmless.
- Failed events are recoverable and observable. *Observable:* met. *Recoverable:* met. Retries are automatic, and `npm run requeue` lists quarantined events and puts them back.
- Reconciliation confirms projections match source data. *Met:* `npm run reconcile`.
- A developer can explain and reproduce every failure drill. *Met* through the tests and the drill script in section 10.

## 14. Built in M5 (replaced in M6)

M5 published `transaction.recorded.v1` through an in-memory bus after `record()` saved a row. It taught three things, and the code was deleted once the outbox replaced it:

- `EventEmitter` runs listeners one after another inside the caller's request, and `emit()` stops at the first one that throws. An unguarded listener could fail a request whose money was already saved and starve the listeners after it. The fix was to guard each listener on its own.
- A listener that returns a rejected promise is an unhandled rejection unless it is caught.
- The save commits first and the event is published second, so there is a gap between them:

| Crash point | Result |
|---|---|
| Before the database commit | No transaction and no event. Correct. |
| After the commit, before or during the publish | The transaction exists, the event is gone for good, and nothing records that it was owed. |
| After the listeners ran | Nothing lost, but anything kept in memory, such as a counter, resets on restart. |

The middle row is the dual-write failure. It is why an in-memory event cannot carry a financial side effect.

## 15. Built in M6

The decision is recorded in [ADR 0005](adr/0005-transactional-outbox.md). This section holds what was built and measured.

**Writing the event.** `create` in `transactions.repository.ts` saves the transaction and its outbox row in one database transaction. A failed outbox insert rolls the transaction back, and a replay or a lost idempotency race writes no second row. The envelope's `eventId` is the outbox row's id. Corrections write two events, a voided one for the original and a recorded one for the replacement, and category changes write one, in the same database transaction as the change. Committing an import that kept at least one row writes one `import.completed.v1` for the whole batch, in the same database transaction as the batch and its rows. Transfers write none, because totals leave them out.

**Claiming.** `infrastructure/messaging/outbox.repository.ts` claims rows with one statement: `UPDATE ... WHERE id IN (SELECT ... FOR UPDATE SKIP LOCKED)`. It takes pending rows that are due, and processing rows whose lease has run out, which belong to a dead worker. Skipped rows are the ones another worker holds. The claim adds one to `attempts`, so an event that keeps killing its worker runs out of attempts instead of looping forever.

**Delivering.** `outbox.worker.ts` runs one batch at a time. A handler that succeeds marks the row delivered. A handler that throws sends the row back with a later retry time, using a capped exponential wait with random jitter. After the last allowed attempt, or for an event type with no handler, the row is quarantined. Only the error's class name is stored, because an error message could contain financial details.

**Placeholder values, not measured:** poll every 1 second, 30 second lease, 5 attempts, a 1 second wait that doubles up to 60 seconds, batches of 10.

**Consumer.** `modules/summaries/monthly-totals.projector.ts` handles `transaction.recorded.v1`, `transaction.voided.v1` and `category.changed.v1`, which all mean the same thing to it: rebuild the month this transaction sits in. A second handler takes `import.completed.v1`: it reads the distinct accounts and months of the batch's stored rows and rebuilds each once, taking the per-month locks in a fixed order so two workers on overlapping months cannot deadlock. `monthlyTotalsHandlers` lists the four types, and the worker and the flow test both use it, so a type missing from the list fails a test. In one database transaction it records the event id in `processed_events`, looks up the stored transaction (the event only points at it, and the lookup checks the user), takes a lock for that user, account and month, and rebuilds that month's `monthly_totals` rows from the posted ledger. Rebuilding, not adding, means a repeated or out-of-order event cannot drift the numbers. The lock matters: without it, two workers rebuilding one month at once could write the older picture last and hide a newer transaction. A malformed event, or one for an unknown transaction or another user's transaction, throws `PermanentFailure` and is quarantined at once, since retrying cannot help.

**Timing check (simulated, 2026-12-09).** `npm run bench:outbox` (`apps/api/scripts/bench/outbox.ts`) runs the real claim and worker code against the test database. The first run was on one laptop, with the database in Docker, all workers in one Node process and handlers simulated by sleeping. An empty claim took about 1 ms, and 200,000 old delivered rows did not slow it. 5,000 events drained at about 520 events per second with one worker, 1,060 with two and 1,880 with four, each handled exactly once. With 25 ms handlers, one worker handled 35 events per second and four handled 140, because a worker handles its batch one event at a time. With 10% injected failures all 1,000 events were delivered, none lost or stuck. A handler that outlasted its lease was run twice. Repeat runs vary by tens of percent on the same machine, so compare runs only on one machine. It was not measured against real network latency or alongside API traffic.

**Lease rule.** Nothing extends a lease while a handler runs. The lease starts when a batch is claimed, so the worker stops starting events once 80% of it is used and hands the unstarted ones back untouched, without charging them an attempt. A single handler that itself runs longer than the lease is still claimed twice, and no batching rule can prevent that. Any consumer can therefore see a duplicate, which is why consumers must tolerate repeats.

**Worker process (removed in M8, see section 20).** `npm run worker` ran `src/worker.ts`, a separate process that shares the API's database code. It polls every second, claims again at once while batches come back full, logs a database error and keeps going, and on SIGINT or SIGTERM finishes the batch in hand before it exits. If a handler hangs, a 10 second deadline forces the exit, and the lease then returns the event for another try.

**Retention.** The worker deletes delivered events and inbox rows older than 7 days (a placeholder) once an hour. Quarantined, pending and processing events are never deleted, since a person has to look at them. An inbox row is only needed while a redelivery is still possible.

**Crash drill (by hand, 2026-12-09).** With the worker off, the real API took 2,000 transactions over HTTP and queued 2,000 pending events while `monthly_totals` stayed empty. The worker was started and killed with `kill -9` after about 2 seconds, leaving 277 delivered, 3 processing and 1,720 pending. One event's work had committed but the worker died before marking it delivered. A restarted worker delivered the rest, and the 3 orphans came back once their 30 second lease ran out. Final state: 2,000 delivered, none quarantined, the inbox holding 2,000 rows, and zero rows where `monthly_totals` differed from a fresh grouping of the ledger. The totals matched on the sum as well (1,980,000 paise of expense). The event already applied before the crash was skipped by the inbox, not applied twice.

**Reconciliation and backlog.** `monthly-totals.reconcile.ts` has `findDifferences`, which lists every user, account, month, category and kind where `monthly_totals` disagrees with the ledger (wrong total, missing row or extra row), and `rebuildAll`, which clears and rebuilds the table from the ledger under a table lock. `npm run reconcile` prints both the backlog and the differences, and rebuilds first with `--rebuild`. While events are still pending, a difference can be plain lag. The outbox backlog (pending, retrying, processing and quarantined counts, and the age of the oldest unfinished event) is logged once a minute, as a warning when anything is quarantined.

**Several processes (2026-12-09).** `npm run drill:workers` (removed in M8 with the table worker) spawned real worker processes, records 6,000 transactions through the real service while they drain, optionally kills one with SIGKILL and restarts it, then checks that every event was delivered once, none quarantined, and no row differs from the ledger. On this machine (8 cores, 16 threads, 22 GB, PostgreSQL in Docker with default memory settings) all runs passed. Work split evenly across processes. With every transaction in one account and two months, throughput was 163, 256, 364 and 398 events per second at 1, 2, 4 and 6 workers, because rebuilds of one account-month take one lock. Spread over 24 accounts, 6 workers kept pace with the recorder at 562 events per second, which is the recorder's limit, not theirs. A single worker handled about 140 to 175 events per second whether the ledger held 500 or 6,000 transactions, so the cost of one event did not grow with the month's size at these sizes. A hot account-month, such as a bulk import into one month, is the case where more workers stop helping. With one of six workers killed, all events were still delivered; 7 were claimed twice (the killed worker's batch) and the drain took 33.5 s instead of 15 s, because those 7 waited out the 30 second lease.

**Delay and pruning (simulated).** With the 1 second poll alone, the time from saving an event to its handler starting was 497 ms at the median, 895 ms at the 95th percentile and 980 ms at most. Deleting 500,000 old delivered events and 500,000 old inbox rows took 0.5 s, and claims running meanwhile had a 99th percentile of 12.9 ms.

**Phase 2 check (by hand, 2026-12-09).** With the real API and worker running, a ₹250 expense in Account A in November, then a correction to ₹260 in Account B in December, then a category change: after each step the monthly totals showed exactly the current picture, with the November row gone after the correction. All four events were delivered and `npm run reconcile` reported a match. A test through the service, outbox, worker and projector does the same, and removing either the voided or the category handler from the list makes it fail.

**Requeue.** `npm run requeue` lists the quarantined events (and changes nothing). With `--all`, or with one or more `--id` values, it puts quarantined events back as new, due now, with a fresh set of attempts, for after the cause is fixed. Only quarantined events are touched, so a delivered, pending or processing event is never changed, even if its id is given. The last error code stays on the row until the event is delivered.

**Phase 3 check (by hand, 2026-12-09).** With the real API and worker running, a 1,000-row import spanning three months was committed over HTTP. It produced one outbox event, one claimed batch and one consumer run that rebuilt all three months, where per-row events would have meant 1,000. Replaying the same commit wrote no second event, and `npm run reconcile` reported a match. The multi-process drill was rerun afterwards, with one of six workers killed and with four workers on a single hot account-month: both passed.

**Wake-up.** A trigger on `outbox_events` (migration `add_outbox_notify`) sends `NOTIFY outbox` once per insert statement, delivered only when the transaction commits. `outbox.listener.ts` holds a connection of its own that listens, never opens a transaction, and reconnects with a growing wait if it is cut. It wakes the worker loop at once, remembers a signal that arrives while the worker is busy, and sets itself signalled after every connect so the loop reads the table straight away. The 1 second poll stays: a signal can be missed, and the poll also notices retries that become due. The backlog report logs how full PostgreSQL's notification queue is and warns past half full, because a full queue would fail the commit of any write that sends a signal.

**Wake-up measured (2026-12-09).** In the benchmark, the wait from saving an event to its handler starting was a median of 540 ms (95th percentile 919 ms, max 931 ms) with the poll alone and 6 ms (7 ms, 17 ms) with the listener. With the real API and worker, 10 spaced transactions waited 4 to 15 ms before being claimed (median 5 ms). After the listener's connection was killed from inside PostgreSQL it was back within seconds, and the next transaction was claimed 26 ms after the request was sent. The multi-process drill passed again with a listener in every worker, including a hard kill of one. Every worker hears every signal, so under load workers claim many small batches instead of fewer full ones (about 800 claims per worker against about 100), with throughput unchanged.

Still to build: nothing in M6. M8 compares RabbitMQ and Kafka (ADR 0006).

## 16. Built in M7: a second consumer

**One handler per event type.** The worker looks up a single handler for each event type, and `transaction.recorded.v1` already had one. `combineHandlers` (`infrastructure/messaging/combine-handlers.ts`) joins the consumers of one type into one handler that runs them in order: monthly totals first, then category suggestions, then repeating-payment detection when `ML_SERVICE_URL` is set. Each consumer has its own name in `processed_events`. If the second one fails, the event is retried, the first finds its inbox row and skips, and only the failed one runs again. Totals therefore never wait for a suggestion on the first attempt.

**The limit.** A consumer that keeps failing holds the event back from every consumer after it, and the event is quarantined for all of them once its attempts run out. Giving each consumer its own progress through the outbox, as Kafka does with consumer groups, would remove this. It means a schema change and a rewrite of the claim logic measured in M6, so it is deferred to M8 and ADR 0006 (not written yet), where the transports are compared.

**Check by hand (2026-12-10).** With the real API and worker as separate processes, three expenses were recorded over HTTP. Two got pending suggestions and one, with text no rule knows, got none. Accepting one and correcting the other moved their amounts into the right category totals through `category.changed.v1`. A second accept answered 409. All five events were delivered and neither log held a warning or an error.

## 17. Built in M7: a consumer that calls another program

**What it does.** `modules/recurring/recurring.consumer.ts` handles `transaction.recorded.v1` and `import.completed.v1`. For a recorded transaction it takes the row's `payee_key` and loads that user's posted payments of the same kind to the same payee, from the year before the newest one. For an import it does the same for each payee in the batch. If a payee has fewer than three payments it asks nothing. Otherwise it sends the dates and amounts to the Python service and stores the answer as a candidate. A new answer refreshes a pending or confirmed candidate and never touches a dismissed one.

**The call stays outside the database transaction.** Reading and the HTTP call happen first. Only then does a short database transaction record the inbox row and write the candidates, so a slow service cannot hold a database connection open. A repeated event is skipped before any call is made.

**Failure rules.** A service that is unreachable, too slow (5 second timeout) or answering 5xx throws an ordinary error, so the outbox retries with growing waits and the event is not marked handled. A 4xx, a reply that is not JSON or a reply of the wrong shape throws `PermanentFailure`, because retrying cannot change the answer, and the event is quarantined. With `ML_SERVICE_URL` unset the consumer is not registered and the worker logs a warning, so totals and category suggestions run without Python.

**Check by hand (2026-12-10).** With the real API, worker and Python service running as separate processes: two payments to one payee produced no candidate and no call; the third produced a pending monthly candidate. With the Python service stopped, a fourth payment still saved with a 201, the worker logged a warning for each failed attempt (error class `TypeError`, which is what `fetch` throws for a refused connection) and retried. After the service was restarted the event was delivered on its fifth attempt and the candidate showed four payments. Neither log held an error.

**Limits.** An import makes one sequential call per payee that has enough history. At the 1,000-row cap this took 2.8 seconds against a 30 second lease (section 18), so it is not a problem today, but a higher cap would need a batch endpoint or parallel calls. The threshold of three is repeated in the TypeScript and in the Python and must be kept equal by hand.

## 18. Scale check (M7, 2026-12-10)

**What this is.** The M7 features measured against a database about 200 times larger than a normal development one. It is a local, single-machine test with invented data, so use it to compare changes and to find weak spots, not to promise capacity.

**Setup.** A throwaway PostgreSQL 18.6 container (`apps/api/scripts/bench/scale-db.sh`, capped at 6 GB and 8 CPUs, with production-like memory settings that were not tuned) holding 50,000 users and 10.6 million transactions, 212 per user over a year: monthly bills (some with amounts that vary more than the detector allows), weekly items, one-off shops and payments to people. Seeding took 5 minutes. The `transactions` table is 4,000 MB, of which the rows are 1,742 MB; the payee-key index is 777 MB, the user and date index 1,004 MB, the primary key 319 MB. The machine has 16 CPUs and 22 GB of memory with no other containers running, so the whole database fits in memory: **every number below is a warm-cache number**, and a cold-cache run was not done. The Python service ran with 4 processes on the same machine, so there is no network latency. Each figure comes from one run; run-to-run variation was not measured.

**How to repeat it.** From `apps/api`: `scripts/bench/scale-db.sh start`, apply the migrations to `finosa_scale`, `npm run bench:scale:seed -- --users 50000`, then `npm run bench:scale -- sizes | lookups | rekey | lists | load | paced | wait | import`. The script refuses to run against any database but `finosa_scale`. `rekey` drops and rebuilds the payee-key column, so reseed if it is interrupted. The pipeline phases need real worker processes and the Python service started by hand, as in section 17.

**The repeat detector's database lookup** (one payee's payments, the exact query the worker runs):

| Clients at once | Lookups per second | p50 | p95 | p99 |
|---|---|---|---|---|
| 1 | 1,222 | 0.7 ms | 1.4 ms | 2.2 ms |
| 16 | 8,469 | 1.5 ms | 3.6 ms | 5.7 ms |
| 32 | 9,301 | 2.9 ms | 6.1 ms | 7.9 ms |

The plan uses the payee-key index and the query itself runs in 0.2 ms. These times include the Prisma client.

**Changing the payee-cleaning rules, first design** (the key was a stored generated column, rebuilt over 10.6 million rows): dropping the column took 0.5 s, adding it back took **218.9 s**, and a plain read that arrived 2 seconds in waited **214 s**, so the table was unavailable for reads and writes for about 3.6 minutes. Rebuilding the index took 15.6 s and blocked writes (a write waited 13.6 s) but not reads. This is why the column was changed; section 19 has the fix and its measurements.

**The review lists** (called at the repository level, 16 at once, after seeding 509,927 suggestions and 260,028 candidates):

| List | Calls per second | p50 | p95 | p99 |
|---|---|---|---|---|
| Suggestions, typical user (about 10 pending) | 1,755 | 7.9 ms | 14.7 ms | 20.2 ms |
| Suggestions, one user with 10,000 pending | 139 | 108.8 ms | 172.3 ms | 186.1 ms |
| Candidates, typical user | 3,686 | 4.0 ms | 8.4 ms | 10.6 ms |
| Candidates, one user with 10,000 pending | 847 | 17.9 ms | 29.6 ms | 33.0 ms |

The suggestion list is slower because it sorts by the transaction's date, which lives on another table, and no index supports that order.

**Saving a transaction** through the real service, with the table at 10.6 million rows: 828 to 896 per second at 16 at once, p50 16 ms, p99 45 to 51 ms. Paced at 100 per second the p50 was 6.1 ms. The write includes its outbox row.

**The worker and the Python service** (real processes):

| Test | Result |
|---|---|
| 1 worker, 10,000 queued events | 56.4 events per second (177 s) |
| 4 workers, 50,000 queued events | 135.1 events per second (370 s), 2.4 times one worker, not 4 times |
| 1 worker without the Python step | 98.6 events per second, about 10 ms an event; the repeat step adds about 7.6 ms |
| Python service alone, 1 client | p50 1.1 ms for 3 to 52 payments, 3.5 ms for 1,000 |
| Python service alone, 16 clients | 3,235 to 4,176 requests per second |
| Steady 100 saves per second for 60 s, 4 workers | saved to fully handled: p50 21 ms, p95 31 ms, p99 240 ms, max 441 ms |
| Overload, 200 saves per second for 30 s | saving stayed fast (p50 6.8 ms); the last event was fully handled 8.6 s after it was saved (about 157 per second over the whole run); wait p50 983 ms, p95 7.1 s; everything drained by itself |
| Import of 1,000 rows, all different payees with history | committed in 1.0 s; the worker handled the event in 2.8 s (lease 30 s), made 1,000 candidates, one attempt |

In every pipeline run all events were delivered, none was retried and none was quarantined. Memory: about 300 MB per worker (1,223 MB for four) and 279 MB for the Python service's 7 processes.

**What it shows.** The lookup, the writes and the candidate list scale comfortably to this size. The Python service is nearly idle: the repeat step costs 7.6 ms an event mostly in database round trips around the call, not in the call. Saving stays fast when the reactions fall behind, which is the point of the outbox. The weak spots are the rule-change migration (an outage of minutes), the suggestion list for a user with a very long backlog, and worker scaling that falls short of linear.

**What it does not show.** Cold-cache behaviour, the API serving requests while the worker runs, real network latency, real statement text, more than one run of anything, or why four workers give 2.4 times and not 4 times (database contention is a guess I did not test). The load test dates its new transactions on consecutive days, which breaks monthly patterns, so it measures the cost of detection and not its results. The seed estimate I made beforehand (8 to 12 GB) was wrong: the database is about 4 GB.

## 19. Changing the payee-cleaning rules without downtime (2026-12-10)

**The problem.** The scale check (section 18) showed that changing the rules for a stored generated column rewrites every row under a lock that blocks reads and writes: 219 s at 10.6 million rows, growing with the table.

**The design.** Migration `payee_key_plain_column` turns the column into a plain one (`ALTER COLUMN ... DROP EXPRESSION`, which keeps the stored values and the index). A function `payee_key_of(kind, merchant, description)` says which rows have a key (income and expense, never a transfer leg), and a trigger `transactions_set_payee_key` fills the key on insert and whenever `kind`, `merchant` or `description` is set. An update that sets only `payee_key` does not fire the trigger, which is how the backfill rewrites old rows. A key written by hand on insert is overwritten.

**How to change the rules.**
1. Write a migration that does `CREATE OR REPLACE FUNCTION clean_payee(...)` with the new rules. It is instant. From that moment every new or edited row uses the new rules; older rows keep their old keys.
2. Run `npm run backfill:payee-key` (optionally `-- --batch 5000`). It walks the table in primary-key order, one short statement per batch, and rewrites only rows whose key differs. It can be stopped and started again, and a second run changes nothing.
3. Until it finishes, a payee can have a mix of old and new keys, so the repeat detector may miss or split it. Run it soon after the migration.
4. Repeating-payment candidates are stored under the payee key they were found with, and the backfill does not touch them. After a rule change, a payee whose key changed keeps its old candidate (pending, confirmed or dismissed) and gets a second one the next time it is detected, so a dismissed payee can come back. There is no step for this yet.

**Measured at 10.6 million rows** (same setup and caveats as section 18; one run each):

| Step | Result |
|---|---|
| Convert the generated column to a plain one with the trigger | under 1 s, no read or write waited (the old rebuild took 219 s and blocked both) |
| Replace `clean_payee` with a rule that drops four more words | 0.00 s |
| Backfill of 1,247,692 changed rows (11.7% of the table), batches of 5,000 | 356 s, 2,140 batches |
| Edit one transaction while it ran | p50 1.3 ms, p95 14.2 ms, p99 18.2 ms, **max 2.0 s** (90,490 edits) |
| Payee lookup while it ran | p50 0.8 ms, p99 1.8 ms, max 75.7 ms (119,924 lookups) |
| Table size before and after | 1,761 MB to 1,959 MB; the index 591 MB to 756 MB, until vacuum reclaims the dead rows |

**What it does not show.** One edit waited 2.0 s and I did not find out why (a checkpoint, vacuum or a lock held by a batch are all possible); a smaller batch size was not tried; the extra space was not measured after vacuum; counting stale rows beforehand is a 17 s full scan, so the script does not do it; and 754 rows fewer changed than counted because the edit probe re-saved them and the trigger fixed them first. The backfill also writes to the write-ahead log, so a replica or backup would see about 1.2 million updates.


## 20. Built in M8: Kafka behind the outbox

The reasons and the alternatives are in [ADR 0006](adr/0006-kafka-event-backbone.md). This section says what was built and what was checked.

**The path of one event.** Recording a transaction still writes the event to the outbox table in the same database transaction. The relay (`npm run relay`, `src/relay.ts`) claims outbox rows with the code from section 15 and publishes each to the Kafka topic `finosa.events`, keyed by the account id. A row is marked delivered only after Kafka confirms it stored the event. Three consumers read the topic, each in its own consumer group named `<topic>.<consumer>` (for example `finosa.events.monthly-totals`): `monthly-totals`, `category-suggestions` and `recurring-detection`. They run in one process (`npm run consumers`) and use the same handlers as before. A consumer ignores event types it has no handler for.

**Failures.** A failing handler moves the event to that consumer's retry topic, `finosa.events.<consumer>.retry-1`, then `retry-2` and `retry-3`, with waits of 5 seconds, 30 seconds and 5 minutes. After the last wait, or at once for `PermanentFailure` or an unreadable message, it goes to `finosa.events.<consumer>.dlt`. The event is written to the next topic and confirmed before the consumer moves on, so a Kafka outage at that moment loses nothing. The messages keep only the error's class name. A retry message is handled only once its time plus the wait has passed. Until then the consumer pauses that partition and Kafka delivers the message again after the resume. `npm run dlt -- list <consumer>` shows a consumer's dead letters and `npm run dlt -- replay <consumer>` copies them into its first retry topic.

<p align="center">
  <img src="diagrams/kafka-flow.svg" alt="The relay claims rows from the outbox table in PostgreSQL and publishes them to the Kafka topic finosa.events, which has 12 partitions and is keyed by account id. Each of three consumers (monthly totals, suggestions, repeat payments) reads every event in a consumer group of its own. A failed event goes to that consumer's retry topics, which wait 5 seconds, 30 seconds and 5 minutes and hand it back to the consumer; one that still fails is parked in that consumer's dead-letter topic." width="100%">
</p>

**Running it locally.** `docker compose --env-file ../apps/api/.env up -d kafka kafka-setup` from `infra/` starts Kafka and creates the 13 topics (`finosa.events` with 12 partitions, the rest with 3). Then set `KAFKA_BROKERS=localhost:9092` and start `npm run relay` and `npm run consumers`. Run one relay only. The Kafka tests skip without `KAFKA_BROKERS`.

**What was checked (2026-12-14, one laptop, one single-node Kafka 4.4.0 with replication factor 1).**
- 750 API tests pass with Kafka running, and 745 pass with 5 skipped without it.
- Events of two accounts published through the real handler arrive in order, each account inside one partition, with the id and type headers.
- A handler that fails twice is tried again after each wait and then succeeds, with nothing in the dead-letter topic. A `PermanentFailure` in one consumer goes straight to its dead-letter topic while another consumer handles the same event once.
- With 3 second waits, pausing the partition gave 2 "not due yet" events. Removing the pause gave 12, because Kafka kept handing the message back.
- The real relay and consumers ran against the development database: one event was delivered and two consumers recorded it, with no dead letters. Recurring detection was not run, because no Python service address was set.
- Crash drill, `npm run drill:kafka -- --consumers 3 --transactions 6000 --kill consumer|relay`. It starts one relay and three consumer processes on throwaway topics and groups, records the transactions through the real service, kills one process with `kill -9` after a third of them and restarts it 3 seconds later. It then checks that every outbox row is delivered, each consumer handled each event exactly once, `monthly_totals` equals the ledger, nothing was dead-lettered and every process exited cleanly. Killing a consumer and killing the relay both passed (one run each; the totals, 6,000 events handled by both consumers, no dead letters). In the relay run Kafka held exactly 6,000 messages, so no event was published twice: the kill fell between batches, and the case of a crash between Kafka's confirmation and marking the row delivered was not exercised. A relay changed to drop about 1 event in 20 made the drill fail (289 of 300 handled), so it can detect loss.
- Speed in those runs, one laptop, three consumer processes with two consumers each: 6,000 transactions were recorded in 15 to 17 seconds and fully handled in 69 seconds (kill consumer) and 73 seconds (kill relay), including the restart and the regrouping that follows. Handling was slower than recording, and I did not investigate why. These are not benchmarks.
- Kafka was stopped for about 15 seconds while the relay held an event. The Kafka client held the send and it succeeded after the restart, on the first attempt. An outage longer than the client's delivery timeout was not run. That timeout is the library's `message.timeout.ms`, 5 minutes by default ([librdkafka configuration](https://github.com/confluentinc/librdkafka/blob/master/CONFIGURATION.md)), so during an outage a send can outlast the 30 second outbox lease. The relay retrying without limit is covered by a test with a producer that always fails.

**Not built or not checked.**
- Throughput of the single relay, and of the consumers. No number is known.
- A broker with more than one node, replication, and the settings that go with them.
- Alerts and metrics on consumer lag and dead-letter counts.
- Splitting the outbox by account to run more than one relay (ADR 0006).
