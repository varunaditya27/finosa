<div align="center">

# Glossary

Plain-language definitions of terms used across these docs. Money terms are defined precisely in [04 Domain Model](04-domain-model.md).

</div>

| Term | Meaning |
|---|---|
| **Minor units** | The smallest coin of a currency stored as a whole number. ₹100.10 is stored as 10,010 paise. Avoids rounding errors that decimals cause. |
| **Ledger** | The list of all recorded money movements. Balances are calculated from it. |
| **Void** | Marking a transaction as cancelled while keeping it on record. It no longer counts in balances or totals. |
| **Paise** | One hundredth of a rupee. FinOSA stores amounts as whole paise, so ₹125.50 is 12550. |
| **Transfer** | Money moved between two of your own accounts. It is not income or spending. |
| **Transfer leg** | One of the two records a transfer is stored as: money out of one account and the same money into the other. They are written together or not at all. |
| **Import batch** | The record of one CSV import: which file it came from (its checksum), how many rows were imported, left out, flagged as repeats or had errors. |
| **Reconciliation** | Comparing your own records with the bank's to check that they agree. In FinOSA you enter a statement's closing balance and date, and the app shows the balance it worked out for that day and the difference. See [AccountingTools](https://www.accountingtools.com/articles/bank-reconciliation). The same word is used for checking that the monthly totals table agrees with the ledger. |
| **Idempotency key** | A unique value the client sends with a request. If the same key arrives again, the server returns the first result instead of repeating the work. |
| **Idempotent** | Safe to repeat: running it again leaves the result unchanged. |
| **Event** | A record that something already happened, such as "transaction recorded". |
| **Command** | A request to do something, such as "record this transaction". It can fail. |
| **Producer / consumer** | The part that emits an event / a part that reacts to it. |
| **Event-driven design (EDA)** | Building a system so parts communicate by emitting and reacting to events. |
| **Message broker** | A separate server (for example RabbitMQ or Kafka) that delivers events between programs. FinOSA uses Kafka. |
| **Transactional outbox** | The event is saved in an "outbox" table in the same database write as the data it describes. A separate relay later reads the table and publishes the event. This avoids "data saved, event lost" (and the reverse), but a relay crash can still cause a repeat, so consumers must tolerate duplicates. |
| **At-least-once delivery** | An event may arrive more than once but is not lost. Consumers must tolerate repeats. |
| **Eventual consistency** | A derived view may briefly lag behind the latest write, then catches up. |
| **Projection** | A summary, such as monthly totals, rebuilt from the original records. |
| **Dual-write problem** | Changing two places, such as a database and a message system, with no way to make both succeed or both fail. A crash between the two writes leaves one changed and the other not. |
| **Worker** | A background program that does jobs outside the request that created them. FinOSA has two: the relay, which moves events from the outbox to Kafka, and the consumers, which react to them. |
| **Lease** | A time-limited claim on a job. A worker that takes an event has 30 seconds to finish it. If the worker dies, the claim runs out and another worker can take the event. Like a library loan that goes back on the shelf if you do not return it. Unlike a library, FinOSA does not let a worker renew the loan. |
| **Quarantine** | Setting aside an event that failed too often or can never succeed, so a person can look at it. Nothing deletes a quarantined event. |
| **Backoff and jitter** | Waiting longer after each failed try (1 second, 2, 4, up to a cap), plus a small random extra, so many failing jobs do not all retry at the same moment. |
| **Inbox table** | A table where a consumer notes which event ids it has handled, so a repeated event is skipped. It is written in the same database transaction as the work. In FinOSA it is `processed_events`. |
| **Row lock and `SKIP LOCKED`** | A row lock reserves a database row while one transaction uses it. `SKIP LOCKED` lets a second worker pass over reserved rows instead of waiting, so two workers never take the same event. See the [PostgreSQL SELECT reference](https://www.postgresql.org/docs/current/sql-select.html). |
| **Advisory lock** | A lock whose meaning the program chooses, held by PostgreSQL until the transaction ends. FinOSA locks "this user, this account, this month" so two workers do not rebuild the same month at once. The database does not enforce it: only code that asks for the lock is held back. See [Explicit Locking](https://www.postgresql.org/docs/current/explicit-locking.html). |
| **Database trigger** | A rule stored in the database that runs by itself when a row is inserted, changed or deleted. FinOSA uses one to send the wake-up signal whenever outbox rows are committed, and one to keep each transaction's payee key up to date. It lives in hand-written migration SQL. |
| **Backlog** | The events waiting in the outbox. Its size, and the age of the oldest one, show whether the worker keeps up. |
| **Rebuild (replay)** | Clearing a derived table and computing it again from the ledger. It never re-runs the original money writes. |
| **Retention** | How long old records are kept before they are deleted. FinOSA deletes delivered events after 7 days. |
| **`LISTEN/NOTIFY`** | A PostgreSQL feature: a program asks to be told when another announces something, so it need not keep checking. The announcement is not stored for a program that is not listening. FinOSA uses it only to wake the worker sooner: the table stays the source of truth and the worker still polls. See [NOTIFY](https://www.postgresql.org/docs/current/sql-notify.html). |
| **Modular monolith** | One deployable program split internally into clearly separated modules. |
| **ORM** | Object-relational mapper: a library that lets code read and write database rows as TypeScript objects instead of hand-written SQL. FinOSA uses Prisma. |
| **Migration** | A versioned script that changes the database's structure, so every environment can be brought to the same state. |
| **Dead-letter** | Parking an event that keeps failing so it can be inspected instead of retried forever. In FinOSA each consumer has its own dead-letter topic, and `npm run dlt` lists and replays it. |
| **Kafka** | A broker that keeps events in an ordered log instead of deleting them once read, so a new reader can start from the beginning. |
| **Topic** | A named log in Kafka. FinOSA's main one is `finosa.events`. |
| **Partition** | One ordered lane inside a topic. Events with the same key always go to the same lane, so they stay in order. The number of lanes caps how many workers of one group can read at once. |
| **Consumer group** | The readers that share one job. Kafka gives each group its own saved place in the log, and splits the partitions among the group's members. |
| **Offset** | A reader's saved place in a partition: the number of the next message to read. |
| **Retry topic** | A topic where a consumer parks a failed event for a while before trying it again. FinOSA has three per consumer, with waits of 5 seconds, 30 seconds and 5 minutes. |
| **Relay** | The process that reads events from the outbox table and publishes them to Kafka. |
| **Zod** | A library that checks incoming data (for example JSON from the app) against a described shape when the program runs. |
| **Composition root** | The single place where an application's parts are created and connected to each other. |
| **ADR** | Architecture decision record: a short file describing one design decision and why it was made. Replaced decisions are kept and marked as superseded. |
| **CSV** | A plain text table where values are separated by commas. |
| **ML service** | A small separate Python program that runs the models. The Node backend asks it for suggestions after saving a transaction. |
| **FastAPI** | A Python library that turns typed functions into web endpoints and describes them in the OpenAPI format. |
| **OpenAPI** | A machine-readable description of a web service's endpoints and fields. Used to generate TypeScript types from the Python service. |
| **uv** | A Python tool that creates isolated environments and pins exact package versions in a lock file. |
| **Retraining** | Rebuilding a model from all examples so far, then testing it before it replaces the old one. |
| **Held-back test set** | Examples kept out of training, used only to score a model honestly. |
| **SLM** | Small language model: a compact chat-style AI that can run on one machine. |
| **Suggestion** | A guess the system makes for the user to review, such as "this 342 rupee payment to SWIGGY is probably Food". It is stored apart from the real transaction and changes no total until the user accepts it. |
| **Precision and coverage** | Two ways to score a suggester. Precision is how often a suggestion is right when one is made. Coverage is how often one is made when it should be. A suggester that guesses rarely can have high precision and low coverage. |
| **Row lock** | A hold a database puts on one row so that others who want to change it wait their turn. `SELECT ... FOR UPDATE` takes it. Used so that accepting a suggestion cannot overwrite a category the user set a moment earlier. |
| **Claim** | Changing a row from "pending" to something else with a condition that only one caller can satisfy, so that of two simultaneous taps only one counts. |
| **Fan-out** | One event reaching several consumers, such as a recorded transaction updating totals and also getting a suggestion. |
| **Payee** | Whoever the money goes to or comes from, such as a shop, a landlord or an employer. |
| **Payee key** | A payee's name boiled down so the same payee always looks the same: `NETFLIX COM 4421 MUMBAI` and `Netflix.com 7710` both become `netflix com`. Used to group payments. |
| **Generated column** | A column the database fills in by itself from other columns of the same row. Code cannot write to it, so it cannot be wrong or forgotten. FinOSA first used one for the payee key, then replaced it with a trigger because changing a generated column's rules locks the whole table. |
| **Repeating payment** | Money that moves on a steady rhythm to or from the same payee, such as rent on the 1st or a subscription every month. |
| **Candidate** | A repeating payment the system thinks it found. It stays a guess until the user confirms or dismisses it. |
| **Gap** | The number of days between two neighbouring payments to the same payee. Monthly payments have gaps of about 30 days. |
| **Tolerance** | How far an amount or a gap may stray and still count as the same. A 10% tolerance on 649 rupees accepts 584 to 714. |
| **Type stripping** | Node removing TypeScript type labels at run time so a `.ts` file runs directly. It does not check types. |
| **Typeface** | A named design of letters and digits, such as Petrona or Familjen Grotesk. In everyday speech, "font". |
| **Tabular numerals** | Digits that all take the same width, so figures in a column line up (1,111.11 sits exactly above 8,888.88). Without them, a narrow "1" shifts the digits beside it. |
| **Hash (password hash)** | A one-way scramble of a password. The same input always gives the same result, but the password cannot be worked out from it. FinOSA stores only the hash. |
| **Salt** | A random value mixed into each password before hashing, so two people with the same password get different hashes. |
| **Argon2id** | A deliberately slow, memory-hungry way to hash passwords, so guessing many passwords from a stolen copy takes a long time. OWASP's first choice. |
| **Session** | A record on the server that says "this person is signed in". The phone proves it with a session token. |
| **Session token** | A long random secret the phone holds after signing in and sends with each request. The server stores only a hash of it, so a copied database cannot be used to sign in. |
| **Idle and absolute timeout** | Two limits on a session: how long it may sit unused, and how long it may last in total however active. |
| **Rate limit** | A cap on how many tries are allowed in a time window, to slow password guessing. |
| **CORS** | The browser rule that decides which web pages may read an API's answers. Only browsers enforce it; a phone app is not affected. |
| **Preflight** | A question a browser asks first (an `OPTIONS` request) before a cross-site request: "may this page do this?". |
| **Shared secret** | A password two programs both know, so one can prove to the other who it is. |
| **Proxy hops** | How many proxies or load balancers sit between the internet and the API. They decide which entry of the `X-Forwarded-For` header is the real caller. |

## Sources

- Transactional outbox: [microservices.io](https://microservices.io/patterns/data/transactional-outbox)
- Kafka delivery, offsets and partitions: [Apache Kafka design docs](https://kafka.apache.org/42/design/design/)
- Idempotency keys: [Stripe API docs](https://docs.stripe.com/api/idempotent_requests)
- ADRs: [adr.github.io](https://adr.github.io)
- Row locks and what a waiting update sees: [PostgreSQL explicit locking](https://www.postgresql.org/docs/current/explicit-locking.html) and [transaction isolation](https://www.postgresql.org/docs/current/transaction-iso.html)
- Passwords and sessions: [OWASP Password Storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) and [Session Management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- CORS and the forwarded-address header: [MDN CORS](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS) and [X-Forwarded-For](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/X-Forwarded-For)
