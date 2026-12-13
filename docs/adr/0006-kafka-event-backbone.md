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
- **One topic, keyed by account id.** Kafka orders messages only within one partition of one topic, and one key always goes to the same partition. Every event carries `payload.accountId`, so all events of one account stay in order across event types.
- **Consumers.** Each consumer reads in its own consumer group, which keeps its own position. One failing consumer no longer affects the others. The `processed_events` check stays, because Kafka's default is at-least-once delivery ([Kafka design: delivery semantics](https://kafka.apache.org/42/design/design/)).
- **Failures.** Non-blocking retry topics with growing waits, then a dead-letter topic. Kafka has no dead-letter feature of its own, so this is code in the consumer ([Factor House](https://factorhouse.io/articles/dead-letter-queues-kafka/)). It replaces quarantine and `npm run requeue`. A failed event leaves its partition so later events keep flowing. Its order against later events of the same account is then not guaranteed, which the consumers already tolerate because they rebuild from the ledger.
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
- Not yet verified: the exact producer settings for no loss and no needless duplicates, behaviour during a broker outage, and rebalancing while several workers run. Tests in this milestone cover them, and this ADR is updated with what they show.
