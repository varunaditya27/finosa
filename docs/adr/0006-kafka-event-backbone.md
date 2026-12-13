<div align="center">

# 0006. Kafka as the event backbone

Status: accepted

</div>

## Context

ADR 0005 delivers events from a database table to consumers in a worker. That is correct and simple, and it measured 400 to 800 events per second on one laptop. It does not fit well once the app has many users and many independent consumers:

- Every new consumer reads the same table, so it adds load to the database that holds the ledger.
- Events are deleted after 7 days, so a new feature cannot be fed the history.
- One consumer that keeps failing gets its event quarantined for all consumers (doc 06, section 8).
- Order within one account is not guaranteed once retries happen.

Planning assumption, not a measurement: hundreds of thousands of users, tens of millions of events a month, and peaks of hundreds of events per second on salary day and month end.

## Decision

- **Broker.** Apache Kafka, in KRaft mode (no separate coordinator program). The comparison with RabbitMQ and with keeping the table is below.
- **The outbox stays.** Saving a transaction still writes its event to `outbox_events` in the same database transaction (ADR 0005). Publishing straight to Kafka from the request would reintroduce the two-writes problem, and a broker outage would fail user requests.
- **The worker becomes a relay.** It claims outbox rows as today and publishes them to Kafka. A row is marked delivered only after Kafka has confirmed it stored the event. A crash between the confirmation and the mark publishes the event twice, which consumers already tolerate.
- **Where it runs.** A separate process, `src/relay.ts` (`npm run relay`), reusing the outbox worker's claim, lease and backoff code with one handler that publishes. It replaces `worker.ts` while Kafka is in use, because both claim the same rows.
- **When Kafka is down.** The relay retries without limit, with the usual wait capped at 60 seconds. A publish failure is never the event's fault, so an outage must not quarantine money events. Only a malformed event is quarantined, at once.
- **One relay process.** Events of one account are published in order only if one process publishes them. Several relays could publish two events of the same account in the wrong order.
- **One topic, `finosa.events`, 12 partitions, keyed by account id.** Kafka orders messages only within one partition of one topic, and one key always goes to the same partition. Every event carries `payload.accountId`, so all events of one account stay in order across event types. The partition count caps how many workers of one consumer group read in parallel. Changing it later changes which partition an account maps to, which can briefly reorder events.
- **Consumers.** Each consumer reads in its own consumer group, which keeps its own position. One failing consumer no longer affects the others. The `processed_events` check stays, because Kafka's default is at-least-once delivery ([Kafka design: delivery semantics](https://kafka.apache.org/42/design/design/)).
- **Failures.** Non-blocking retry topics with growing waits, then a dead-letter topic. Kafka has no dead-letter feature of its own, so this is code in the consumer ([Factor House](https://factorhouse.io/articles/dead-letter-queues-kafka/)). A failed event leaves its partition so later events keep flowing. Its order against later events of the same account is then not guaranteed, which the consumers already tolerate because they rebuild from the ledger.
  - Three retry tiers with waits of 5 seconds, 30 seconds and 5 minutes, then the dead-letter topic: four tries in all. An event whose handler throws `PermanentFailure`, or that cannot be read, goes to the dead-letter topic at once.
  - Retry and dead-letter topics belong to one consumer (`finosa.events.<consumer>.retry-1` to `retry-3` and `finosa.events.<consumer>.dlt`, 3 partitions each). A shared retry topic would hand one consumer's failure to every other consumer.
  - A consumer reads its main topic and its own retry topics. A retry message is handled only once its timestamp plus the tier's wait has passed. Until then the consumer pauses that partition and has the message delivered again after the resume, which also means its offset is not saved while it waits ([Spring Kafka retry topics](https://docs.spring.io/spring-kafka/reference/retrytopic/how-the-pattern-works.html), [Confluent client guide](https://github.com/confluentinc/confluent-kafka-javascript/blob/master/INTRODUCTION.md)).
  - A failed event is published to the next topic and confirmed before the consumer moves on, so a Kafka outage at that moment redelivers the original and loses nothing.
  - Each consumer has its own group, named `<topic>.<consumer>` (for example `finosa.events.monthly-totals`), and so its own saved place. The topic name is the setting `KAFKA_TOPIC` (default `finosa.events`), which only the crash drill changes, so a drill's groups can never mix with the development ones. The existing handlers are reused unchanged. A consumer ignores event types it has no handler for.
  - One process, `src/consumers.ts`, runs all three groups. More copies of it share the partitions, up to 12.
  - `npm run dlt` lists one consumer's dead letters and replays them into its first retry topic. It replaces `npm run requeue` for consumer failures.
- **Client library.** `@confluentinc/kafka-javascript`, maintained by Confluent and built on librdkafka. It is a native module, so container images must carry its binary.

## Alternatives considered

- **Keep the table only.** Nothing new to run, and enough for low volume on one database. It cannot replay history, and every consumer adds database load.
- **RabbitMQ with quorum queues.** Retries, delays and dead-letter queues are built in, and one queue per consumer closes the failure gap. A queue deletes a message once it is handled, so there is no replay, and order per account needs extra care ([RabbitMQ quorum queues](https://www.rabbitmq.com/docs/quorum-queues)). Right for task-style work at moderate scale.
- **Blocking retry in Kafka.** Keeps order, but one bad event stalls every event behind it in that partition.
- **`kafkajs`.** Last published February 2023, so it is not maintained. `@platformatic/kafka` is pure JavaScript and newer, with a smaller community.

## Consequences

- One more system to run, watch and back up. Local work uses the official `apache/kafka` image with one node and replication factor 1, which is not safe for production.
- Replay becomes possible within the topic's retention time, which is a setting to choose.
- A message moved to a retry topic can be handled after a later message of the same account.
- Dead-letter topics need monitoring and a replay command.
- Deferred: scaling the relay past one process. The way is to split `outbox_events` by a hash of the account id into slices (a column and a migration), with one relay per slice, so each account is still published by one process. One relay is expected to be enough for the planning assumption above, but that is unmeasured.
- Checked (doc 05 section 20): order per account inside one partition, retries after their wait, per-consumer dead letters, the pause that stops endless redelivery, and a short broker stop absorbed by the client.
- Crash drill (`npm run drill:kafka`, doc 05 section 20): killing a consumer process or the relay mid-run lost nothing and handled every event once.
- Not yet checked: an outage longer than the client's delivery timeout (5 minutes by default, longer than the 30 second outbox lease), a relay crash that actually publishes an event twice, and the throughput of the relay and the consumers. A single node with replication factor 1 is for development only.
