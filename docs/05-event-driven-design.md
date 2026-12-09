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
- suggest a category (later);
- update recurring-payment candidates (later);
- evaluate alert rules (later);
- generate a grounded insight (later).

Correctness checks, authorization and the core database write stay inside the command's own transaction. Never defer them to an event.

<p align="center">
  <img src="diagrams/event-flow.svg" alt="Flow from a recorded transaction through the outbox, worker and dispatcher to the consumers." width="100%">
</p>

## 3. Learning stages

**A. Event contracts.** Define event names and payloads, and test when events should be produced. A TypeScript type alone delivers nothing.

**B. In-process events.** Use an `EventEmitter` or a local dispatcher to see publish and subscribe mechanics. Its limits: a crash can lose the event, a listener can fail, and nothing is persisted or retried. Never treat an in-memory event as proof that a financial side effect happened. This stage is for learning only.

**C. Transactional outbox.** Insert the transaction and an outbox record in one PostgreSQL transaction. A separate worker polls unprocessed records and dispatches them after commit. This fixes the dual-write failure where the database commit succeeds but publishing fails. It does not give exactly-once processing.

**D. Consumer reliability.** Store the processed `event_id` per consumer and make changes idempotent. Retry transient failures with backoff, and quarantine events that keep failing (also called dead-lettering). Handle a crash after the consumer did its work but before it acknowledged.

**E. Broker.** Compare RabbitMQ and Kafka against actual needs: routing, throughput, replay, ordering, operating effort, cost. Add one only if it solves or teaches something that a database-backed worker cannot.

**F. Observability.** Monitor outbox backlog, age of the oldest pending event, retry rate, poison messages, consumer lag and projection reconciliation. Then practice containerization and Kubernetes under a test workload.

## 4. Event catalog (proposed)

| Event | Emitted after | Possible consumer | MVP status |
|---|---|---|---|
| `transaction.recorded.v1` | A posted transaction is saved | Reports projector | First durable event |
| `transaction.updated.v1` | An allowed update is committed | Reports projector | When updates need projections |
| `transaction.voided.v1` | A void (the first half of a correction) is committed | Reports projector | With corrections |
| `import.completed.v1` | An import batch is committed | Import summary, metrics | Later |
| `category.changed.v1` | A user reclassifies a transaction | Analytics projector | Later |
| `recurring.detected.v1` | A detector confirms a candidate | Notifications | Later |
| `budget.threshold-crossed.v1` | An evaluator detects a crossing | Alerting | Later |

Name events in the past tense. Each one states a committed business fact, not a wish for work.

## 5. Envelope and privacy

```ts
export type TransactionRecordedV1 = {
  eventId: string;                    // UUID; globally unique
  eventType: 'transaction.recorded.v1';
  schemaVersion: 1;
  occurredAt: string;                 // ISO 8601 timestamp
  aggregateId: string;                // transaction ID
  aggregateVersion: number;           // for ordering/conflict detection
  correlationId: string;              // trace across a user workflow
  payload: {
    transactionId: string;
    userId: string;
    accountId: string;
  };
};
```

Keep payloads minimal. An event points to a record, and consumers fetch more through authorized internal data access. User identifiers are sensitive metadata, so restrict event access and redact identifiers in logs. Do not publish raw bank statement rows, credentials or full descriptions by default.

Version event types explicitly, document which fields are required, and keep old consumers working or plan their migration.

## 6. What the outbox protects

| Failure | Without outbox | With same-transaction outbox |
|---|---|---|
| Database transaction rolls back | An event may be published for data that never existed | Neither the transaction nor the outbox row persists |
| Database commits, app crashes before publishing | The event can be lost for good | The outbox row survives for the worker |
| Worker publishes, then crashes before marking delivered | May resend | Still may resend, so the consumer must be idempotent |

The target guarantee is durable at-least-once delivery combined with idempotent processing. Exactly-once execution across unrelated systems is not available.

## 7. Outbox schema (conceptual)

```text
outbox_events
  id UUID PRIMARY KEY
  event_type TEXT
  aggregate_id UUID
  aggregate_version INTEGER
  payload JSONB
  occurred_at TIMESTAMPTZ
  available_at TIMESTAMPTZ
  attempts INTEGER
  status TEXT   # pending / processing / delivered / quarantined
  last_error_code TEXT NULL
```

Worker algorithm:

1. Claim available rows safely under concurrency, for example with PostgreSQL `FOR UPDATE SKIP LOCKED` in short transactions, or with a lease.
2. Deliver to a handler or broker.
3. Mark delivered only after the downstream acknowledges.
4. On a transient failure, increment `attempts` and schedule a retry with capped exponential backoff and jitter.
5. On repeated or permanent failure, quarantine the row and alert. Keep enough metadata to replay it safely.

The lease and retry design must cover worker crashes and avoid rows stuck in `processing`. Do not hold a database lock during unbounded network calls.

## 8. Consumer idempotency

A consumer may see the same event more than once. Two common approaches:

- **Inbox table.** `UNIQUE (consumer_name, event_id)`, with the consumer's result and the processed marker written in the same database transaction.
- **Idempotent recompute.** Derive the projection from authoritative transaction state using stable identifiers, instead of adding `amount` each time a notification arrives.

Tests must show that replaying an event N times ends in the same state as processing it once. For external side effects such as push or email, use the provider's idempotency support or deduplication, and document the limits.

## 9. Ordering and replay

Do not assume a global event order. If order matters for an account or transaction, use an explicit aggregate version and make projection updates version-aware. Otherwise derive from authoritative state. Several workers can race.

If transactions can be edited or voided, a running `+amount` projection can go wrong. Prefer a per-transaction projection keyed by transaction ID, or rebuild totals from authoritative records. Replay means clearing and rebuilding derived projections. It never means re-applying the original ledger writes.

## 10. Failure drills

| Experiment | What it proves |
|---|---|
| Crash before database commit | No transaction and no outbox row |
| Crash after database commit | The outbox row survives and is dispatched later |
| Deliver twice | The consumer's outcome equals a single delivery |
| Kill the worker mid-processing | Lease and retry recovery works |
| Broker or consumer unavailable | Transaction capture keeps working and the outbox grows visibly within bounds |
| Malformed event | Quarantined with safe error metadata, with no endless crash loop |
| Out-of-order updates | The projection stays correct or detects the missing version |
| Replay all events | The rebuilt projection matches the authoritative totals |

## 11. RabbitMQ or Kafka

| Question | RabbitMQ often fits | Kafka often fits |
|---|---|---|
| Task delivery and routing? | Strong candidate | Possible, different model |
| Long-lived event log and replay? | Less native | Strong candidate |
| High-volume ordered partitions? | Can be configured | Strong candidate |
| Simple for a solo MVP? | Still overhead | Usually more overhead |

Current recommendation: neither on day one. Use a PostgreSQL outbox and worker first. Add a broker as a later milestone and record the choice in an ADR.

## 12. Folder boundaries (when implemented)

<p align="center">
  <img src="diagrams/event-code-layout.svg" alt="Folders that hold event code once it exists." width="100%">
</p>

## 13. Definition of done

- Event contracts are documented and versioned.
- The transaction and its outbox row are written atomically.
- Retries do not duplicate financial side effects.
- Failed events are recoverable and observable.
- Reconciliation confirms projections match source data.
- A developer can explain and reproduce every failure drill.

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

## 15. Built in M6 (in progress)

The decision is recorded in [ADR 0005](adr/0005-transactional-outbox.md). This section holds what was built and measured.

**Writing the event.** `create` in `transactions.repository.ts` saves the transaction and its outbox row in one database transaction. A failed outbox insert rolls the transaction back, and a replay or a lost idempotency race writes no second row. The envelope's `eventId` is the outbox row's id. Corrections, transfers and imports write no event yet.

**Claiming.** `infrastructure/messaging/outbox.repository.ts` claims rows with one statement: `UPDATE ... WHERE id IN (SELECT ... FOR UPDATE SKIP LOCKED)`. It takes pending rows that are due, and processing rows whose lease has run out, which belong to a dead worker. Skipped rows are the ones another worker holds. The claim adds one to `attempts`, so an event that keeps killing its worker runs out of attempts instead of looping forever.

**Delivering.** `outbox.worker.ts` runs one batch at a time. A handler that succeeds marks the row delivered. A handler that throws sends the row back with a later retry time, using a capped exponential wait with random jitter. After the last allowed attempt, or for an event type with no handler, the row is quarantined. Only the error's class name is stored, because an error message could contain financial details.

**Placeholder values, not measured:** poll every 1 second, 30 second lease, 5 attempts, a 1 second wait that doubles up to 60 seconds, batches of 10.

**Consumer.** `modules/summaries/monthly-totals.projector.ts` handles `transaction.recorded.v1`. In one database transaction it records the event id in `processed_events`, looks up the stored transaction (the event only points at it, and the lookup checks the user), takes a lock for that user, account and month, and rebuilds that month's `monthly_totals` rows from the posted ledger. Rebuilding, not adding, means a repeated or out-of-order event cannot drift the numbers. The lock matters: without it, two workers rebuilding one month at once could write the older picture last and hide a newer transaction. A malformed event, or one for an unknown transaction or another user's transaction, throws `PermanentFailure` and is quarantined at once, since retrying cannot help.

**Timing check (simulated, 2026-12-09).** `npm run bench:outbox` (`apps/api/scripts/bench/outbox.ts`) runs the real claim and worker code against the test database. The first run was on one laptop, with the database in Docker, all workers in one Node process and handlers simulated by sleeping. An empty claim took about 1 ms, and 200,000 old delivered rows did not slow it. 5,000 events drained at about 520 events per second with one worker, 1,060 with two and 1,880 with four, each handled exactly once. With 25 ms handlers, one worker handled 35 events per second and four handled 140, because a worker handles its batch one event at a time. With 10% injected failures all 1,000 events were delivered, none lost or stuck. A handler that outlasted its lease was run twice. Repeat runs vary by tens of percent on the same machine, so compare runs only on one machine. It was not measured against real network latency or alongside API traffic.

**Lease rule.** Nothing extends a lease while a handler runs. The lease starts when a batch is claimed, so the worker stops starting events once 80% of it is used and hands the unstarted ones back untouched, without charging them an attempt. A single handler that itself runs longer than the lease is still claimed twice, and no batching rule can prevent that. Any consumer can therefore see a duplicate, which is why consumers must tolerate repeats.

**Worker process.** `npm run worker` runs `src/worker.ts`, a separate process that shares the API's database code. It polls every second, claims again at once while batches come back full, logs a database error and keeps going, and on SIGINT or SIGTERM finishes the batch in hand before it exits. If a handler hangs, a 10 second deadline forces the exit, and the lease then returns the event for another try.

**Retention.** The worker deletes delivered events and inbox rows older than 7 days (a placeholder) once an hour. Quarantined, pending and processing events are never deleted, since a person has to look at them. An inbox row is only needed while a redelivery is still possible.

**Crash drill (by hand, 2026-12-09).** With the worker off, the real API took 2,000 transactions over HTTP and queued 2,000 pending events while `monthly_totals` stayed empty. The worker was started and killed with `kill -9` after about 2 seconds, leaving 277 delivered, 3 processing and 1,720 pending. One event's work had committed but the worker died before marking it delivered. A restarted worker delivered the rest, and the 3 orphans came back once their 30 second lease ran out. Final state: 2,000 delivered, none quarantined, the inbox holding 2,000 rows, and zero rows where `monthly_totals` differed from a fresh grouping of the ledger. The totals matched on the sum as well (1,980,000 paise of expense). The event already applied before the crash was skipped by the inbox, not applied twice.

**Reconciliation and backlog.** `monthly-totals.reconcile.ts` has `findDifferences`, which lists every user, account, month, category and kind where `monthly_totals` disagrees with the ledger (wrong total, missing row or extra row), and `rebuildAll`, which clears and rebuilds the table from the ledger under a table lock. `npm run reconcile` prints both the backlog and the differences, and rebuilds first with `--rebuild`. While events are still pending, a difference can be plain lag. The outbox backlog (pending, retrying, processing and quarantined counts, and the age of the oldest unfinished event) is logged once a minute, as a warning when anything is quarantined.

**Several processes (2026-12-09).** `npm run drill:workers` spawns real worker processes, records 6,000 transactions through the real service while they drain, optionally kills one with SIGKILL and restarts it, then checks that every event was delivered once, none quarantined, and no row differs from the ledger. On this machine (8 cores, 16 threads, 22 GB, PostgreSQL in Docker with default memory settings) all runs passed. Work split evenly across processes. With every transaction in one account and two months, throughput was 163, 256, 364 and 398 events per second at 1, 2, 4 and 6 workers, because rebuilds of one account-month take one lock. Spread over 24 accounts, 6 workers kept pace with the recorder at 562 events per second, which is the recorder's limit, not theirs. A single worker handled about 140 to 175 events per second whether the ledger held 500 or 6,000 transactions, so the cost of one event did not grow with the month's size at these sizes. A hot account-month, such as a bulk import into one month, is the case where more workers stop helping. With one of six workers killed, all events were still delivered; 7 were claimed twice (the killed worker's batch) and the drain took 33.5 s instead of 15 s, because those 7 waited out the 30 second lease.

**Delay and pruning (simulated).** With a 1 second poll, the time from saving an event to its handler starting was 497 ms at the median, 895 ms at the 95th percentile and 980 ms at most. Deleting 500,000 old delivered events and 500,000 old inbox rows took 0.5 s, and claims running meanwhile had a 99th percentile of 12.9 ms.

Still to build: corrections and imports as event sources, and `LISTEN/NOTIFY` as a faster wake-up beside the poll.
