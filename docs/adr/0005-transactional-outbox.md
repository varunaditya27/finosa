<div align="center">

# 0005. Transactional outbox and database-backed worker

Status: accepted. The worker that delivered rows to handlers was replaced in M8 by the relay and the consumers ([ADR 0006](0006-kafka-event-backbone.md)). The table, the claim and the retry code stay.

</div>

## Context

Recording a transaction and announcing it are two writes to two places. If the process dies between them, the transaction exists and the announcement is gone, and nothing records that it was owed. M5 showed this with an in-memory bus. Reactions such as monthly totals, and later suggestions and alerts, must not depend on a message that can vanish.

## Decision

- Saving a new transaction, correcting one (a voided event for the original and a recorded event for the replacement), setting a category and committing an import (one event for the whole batch) each also insert rows in `outbox_events`, in the same database transaction as the change. The change and its events are saved together or not at all. The event's id is the outbox row's id. The event carries ids only, never amounts or descriptions.
- A separate worker process (`npm run worker`) delivers the rows. It polls every second. One statement claims a batch: `UPDATE ... WHERE id IN (SELECT ... FOR UPDATE SKIP LOCKED)`, which marks the rows as processing with a 30 second lease and counts an attempt. A row whose lease has run out belongs to a dead worker and can be claimed again.
- A failed handler puts the row back with a later retry time: a wait that doubles from 1 second up to 60 seconds, with a random part so many retries do not fire together. After 5 attempts, for an event type nobody handles, or when the handler throws `PermanentFailure`, the row is quarantined. Only the error's class name is stored and logged.
- Delivery is at least once. A consumer writes a row in `processed_events` (unique per consumer and event id) in the same database transaction as its work, and rebuilds derived data from the ledger instead of adding to it. A repeat, or events arriving out of order, then leaves the same state.
- The worker stops starting events from a batch once 80% of the lease is used and hands the rest back without charging an attempt.
- Delivered events and inbox rows are deleted after 7 days. Quarantined, pending and processing events are never deleted. `npm run requeue` lists quarantined events and puts them back, with a fresh set of attempts, once the cause is fixed.
- No external broker for now. ADR 0006 will compare RabbitMQ and Kafka at M8. A database trigger sends a `NOTIFY` signal when outbox rows are committed, and each worker holds a listening connection of its own that wakes its loop at once. The signal carries no data and is not a record: the table stays the source of truth, and the 1 second poll stays as the safety net. It also stays at 1 second because it is what notices retries that become due after their wait.

The numbers (poll interval, lease, attempts, backoff, batch size, retention) are placeholders chosen for learning and are set in one place, `DEFAULT_OUTBOX_CONFIG`.

## Alternatives considered

- **Publish from memory after the commit (M5).** Simple, but a crash between commit and publish loses the event.
- **Publish to a broker inside the request.** The same two-write problem, and a broker outage would fail user requests.
- **`LISTEN/NOTIFY` alone.** The signal is not stored. PostgreSQL documents that a full notification queue makes the sender's commit fail ([NOTIFY](https://www.postgresql.org/docs/current/sql-notify.html)), which must never happen to a money write.
- **A broker now.** More to run and watch, with no need yet. M8 revisits it.

## Consequences

- Recording keeps working while the worker is down. Events wait in the table, and the backlog (counts and age of the oldest event) is logged every minute.
- Duplicates can happen: when a worker dies after its consumer committed but before the row was marked delivered, and when one handler runs longer than the lease. Every consumer must tolerate them.
- Two writers share `monthly_totals`, kept apart by two locks: a per-month advisory lock for handlers (an application-defined lock that PostgreSQL releases when the transaction ends, [Explicit Locking](https://www.postgresql.org/docs/current/explicit-locking.html)), and a table lock for the full rebuild.
- Rebuilding a month per event is simple and correct, but one busy account-month serialises the workers on its lock. Measured on one laptop: 398 events per second with 6 workers when all transactions shared one account and two months, and at least 562 when spread over 24 accounts (the recorder's limit). Imports publish one event per batch, so a large import rebuilds each month once: a 1,000-row import over three months was one event and three rebuilds.
- Transfers write no event, because totals leave them out. `npm run reconcile` shows any difference between the totals and the ledger, and `--rebuild` repairs it.
- The wake-up cut the wait between saving an event and its handler starting from a median of 540 ms (95th percentile 919 ms) to 6 ms (7 ms), measured in the benchmark, and to a median of 5 ms (at most 15 ms) with the real API and worker. The documented limits shape the design: the signal is sent only after the commit, and is merged within a transaction, so the trigger runs once per statement. Nothing guarantees a signal reaches a listener that is disconnected at that moment, so each connect is followed by an immediate read of the table, and the poll covers any gap. A listening session left in a long transaction would stop PostgreSQL clearing its notification queue, and a full queue (8 GB by default) makes commits that send a signal fail, which would fail a money write. The listener therefore never opens a transaction (tested), and the backlog report logs the queue's fill level and warns past half full.
- Every worker hears every signal, so under steady load workers claim as soon as one event arrives. In the six-worker drill this meant about 800 small claims per worker where polling alone made about 100 full ones, with no change in throughput (171 against 178 events per second).
- The listener needs a direct connection to PostgreSQL. The PostgreSQL and `pg` pages read for this decision say nothing about connection poolers such as PgBouncer, so behaviour behind one is not verified.
- The worker is a second entry file in `apps/api`, sharing the database code. Splitting it into its own package later is a move, not a rewrite.
- The timings were measured against a local database. Network latency to a hosted database is untested.
- Detail, measurements and drills are in [Event-Driven Design](../05-event-driven-design.md).
