<div align="center">

# System Architecture

Status: design decisions recorded. The API, the mobile app, the outbox relay and the Kafka consumers are built. The Python ML service is built for repeating-payment detection.

</div>

## 1. Overview

Start as a modular monolith: one deployable backend, one mobile app, one relational database, with explicit boundaries between application, domain and persistence code. Use events for changes that have independent downstream reactions. Do not use them in place of ordinary function calls.

<p align="center">
  <img src="diagrams/architecture-overview.png" alt="Mobile app calls the Node.js API over HTTPS; the API reads and writes PostgreSQL; a separate relay claims events from the database and publishes them to Kafka; consumers read them from Kafka and call a small Python service over HTTP." width="100%">
</p>

Essential user-facing writes are synchronous. Reactions that can lag, such as monthly totals, are asynchronous: the API saves an event in the database, a separate relay publishes it to Kafka, and consumers react to it.

## 2. Units and responsibilities

| Unit | Starts with | Owns | Does not own |
|---|---|---|---|
| Mobile app | React Native with Expo | UI, input validation, navigation | The ledger as source of truth |
| API service | Node.js + TypeScript on plain `node:http`, with small supporting libraries such as Zod | Auth boundary, orchestration, validation, domain actions | Long-running AI or background jobs |
| PostgreSQL | Local Docker database | Durable account and transaction state | Business decisions |
| Relay | Node.js + TypeScript, an entry file in `apps/api` | Publishing outbox events to Kafka | Primary request validation |
| Consumers | Node.js + TypeScript, an entry file in `apps/api` | Async processing in three consumer groups: monthly totals, category suggestions, repeating payments | Primary request validation |
| Kafka | Apache Kafka | Holds the events in order for the consumers, with retry and dead-letter topics | Business rules |
| ML service | Python 3.12 with FastAPI, in `ml/`, managed by `uv` | Finds repeating payments from dates and amounts it is sent; later model inference and training scripts | Financial truth, ledger writes. Details in [AI and ML Design](07-ai-ml-design.md) |
| Message broker (optional, later) | RabbitMQ or Kafka, to be evaluated | Durable transport and routing | Authoritative financial data |

The API uses Node's built-in `node:http` module instead of an application framework, so routing, body parsing and the request lifecycle stay visible. Small libraries are fine; NestJS is not used. Zod (a validation library) checks incoming JSON at runtime, because TypeScript types disappear when the program runs.

## 3. Suggested repository layout

<p align="center">
  <img src="diagrams/repository-layout.svg" alt="Repository layout: apps (the API with its relay and consumers, and the mobile client), ml (the Python service), docs and infra, with the API split into business modules and an infrastructure folder." width="100%">
</p>

Create a directory only when it holds real code. The API is organised by feature first: each module owns its own rules and exposes a narrow interface, so other modules do not reach into its tables. Modules built so far are accounts, categories, transactions, transfers, imports, summaries, suggestions and recurring (plus a health endpoint). Pure rules used by several modules, such as the money amount check, live in `src/shared/`. Code common to all requests (config, HTTP, logging) lives in `src/infrastructure/`. Auth, users, budgets and insights come later. The Python ML service lives in `ml/` at the repo root and is not part of the npm workspaces. `packages/financial-core` is created only if pure money logic must be shared between the API and the mobile app.

### Layers inside a module

Each feature keeps its layers together (for example `transaction.routes.ts`, `.controller.ts`, `.service.ts`, `.repository.ts`, `.schemas.ts`, `.test.ts`):

| Layer | Responsibility |
|---|---|
| Routes | Match an HTTP method and URL, such as `GET /api/v1/transactions` |
| Middleware | Common request work: authentication, logging, correlation IDs |
| Controllers | Translate an HTTP request into a service call and a response. No calculations or SQL |
| Services | Business workflows and rules. Usable without HTTP, including from a background consumer |
| Repositories | All database access through Prisma, behind an interface so services can be tested with fakes |
| Integrations | Isolate outside systems such as a financial-data source or an AI provider |
| Domain | Financial concepts and rules: money, transactions, balances |

`app.ts` assembles repositories, services and controllers (the composition root: the one place where parts are wired together, passed in as constructor or factory arguments). `server.ts` only starts the network listener, and `relay.ts` and `consumers.ts` start the relay and the consumers. Keeping `app.ts` apart lets tests build the app without opening a port.

## 4. Request flow

For `POST /transactions`:

1. The app sends an authenticated request with a client-generated idempotency key.
2. The HTTP layer validates the request shape and the user's identity.
3. The application service checks account ownership and runs the domain operation.
4. The persistence layer writes all required records in one database transaction.
5. After commit, the API returns the stable transaction ID.
6. The same database transaction also writes an outbox record, which a separate relay publishes to Kafka asynchronously (see [ADR 0005](adr/0005-transactional-outbox.md) and [ADR 0006](adr/0006-kafka-event-backbone.md)).

<p align="center">
  <img src="diagrams/record-transaction-sequence.svg" alt="Sequence of recording a transaction: mobile, API, domain logic, PostgreSQL, and a background relay that claims the outbox record, publishes it to Kafka and marks it delivered." width="100%">
</p>

## 5. Command, query, event

- **Command:** a request to do something, such as `RecordTransaction`. It can fail and needs authorization and invariant checks.
- **Query:** a read, such as monthly spending. Queries read the authoritative tables. The `monthly_totals` table is built by a consumer and no endpoint reads it yet.
- **Event:** a past fact, such as `transaction.recorded.v1`. It is not an instruction to any particular consumer.

Avoid turning an in-process method call into a broker message, or delaying a required write for the sake of architectural purity.

## 6. Data consistency

- PostgreSQL is the source of truth for accounts and posted transactions.
- At MVP scale, prefer synchronous reads from authoritative tables.
- Derived projections updated asynchronously are eventually consistent: they may lag the latest write.
- Provide reconciliation and rebuild tools before relying on any projection. Both exist for `monthly_totals`: `npm run reconcile` compares it with the ledger, and `-- --rebuild` clears and rebuilds it.
- The transaction write and the outbox insert are atomic.

## 7. Authentication and security

Design security before collecting real data.

- Scope every account and transaction query to the authenticated user. Every route needs a signed-in user unless it is marked public (health, sign up, sign in); a route nobody marks is protected.
- Login is email and password, with a random session token that the server stores only as a hash (ADR 0007). The phone keeps it in secure device storage.
- Check authorization in application and persistence code, not only by hiding mobile screens.
- Sign-in and sign-up tries are rate limited per email and per address. TLS is still to be required at hosting time, and the consumers' calls to the Python service carry a shared secret but are not encrypted.
- Browsers may call the API only from origins listed in `ALLOWED_ORIGINS`. The phone app sends no origin and is not affected.
- Never log full bank descriptions, credentials, statement files or secrets.
- Restrict database credentials and network exposure.

Settings that must be right when the API sits behind a proxy or load balancer: `TRUSTED_PROXY_HOPS` (how many proxies to skip when reading the caller's address), `ALLOWED_ORIGINS`, and `ML_SHARED_SECRET`. The known gaps are in the roadmap, section 8.

## 8. Operations

**Start small:** a health endpoint, structured logs with correlation IDs, a migration workflow, integration tests against PostgreSQL, one-command local setup.

**When events arrive:** built so far are the outbox backlog and the age of the oldest unfinished event (logged every minute, together with how full PostgreSQL's notification queue is, as a warning when anything is quarantined or the queue is more than half full), retry counts, and failure reasons reduced to an error class name. Not built yet: trace IDs across producers and consumers (events carry no correlation id) and alerts on stuck processing.

**Deployment path:** local processes, then Docker Compose, then one hosted API and database, then the relay and consumers as separate processes, then Kubernetes as a learning milestone rather than an MVP requirement.

## 9. Technology decisions

| Decision | Position | Reason |
|---|---|---|
| Node.js + TypeScript backend | Established | One language across backend and mobile; visible runtime behavior |
| React Native with Expo | Chosen | React Native's own docs recommend starting with a framework such as Expo; it handles phone build setup |
| NestJS | Not the default | Keep wiring and the request lifecycle visible |
| PostgreSQL | Chosen | Transactions, constraints, migrations |
| Plain `node:http` + Zod | Chosen | Visible request lifecycle; runtime validation at the boundary |
| Node 26, falling back to 24 | Chosen | 26 is the long-term-support line since late October 2026 by the sources checked; fall back to 24 if Prisma 7, Vitest or the Expo tools fail on it |
| `tsx` and Vitest, `tsc --noEmit` for types | Chosen | Fast TypeScript runs and a common test runner; the compiler does the type checking |
| Python 3.12, FastAPI and `uv` for the ML service | Chosen, built | Best ML tools are in Python; `uv` pins exact versions in a lock file. Python is held to 3.12 by `.python-version` and an upper bound in `pyproject.toml` |
| OpenAPI types from Python, checked with Zod in Node | Chosen; types not generated yet, a hand-written Zod check is used (doc 07, section 12) | One source of truth for message shapes between the two services |
| Prisma ORM, pinned to 7.x | Chosen | Typed data access and managed migrations. The version 8 release candidate is not used until it is stable. Database rules such as `CHECK (amount_minor > 0)` are added by hand-editing the generated migration SQL |
| npm workspaces | Chosen | Ships with Node.js; no extra tool to learn |
| Fonts: Petrona and Familjen Grotesk, via `@expo-google-fonts` | Chosen | Distinctive pair that both include the rupee sign and open-licensed. Familjen Grotesk's digits align by default. Petrona needs tabular numerals switched on for any number. Details in the [brand guidelines](../assets/brand/BRAND_GUIDELINES.md) |
| Outbox table and a polling relay | Chosen ([ADR 0005](adr/0005-transactional-outbox.md)) | Durable capture of every event with no loss between the database and Kafka |
| Broker | Kafka, chosen and built in M8 ([ADR 0006](adr/0006-kafka-event-backbone.md)) | Order per account, replay of history, and a saved place for each consumer |
| Kubernetes | Deferred | Learn once deployments and consumer scaling exist |

## 10. Checkpoints before adding a module or service

1. Which business capability does it own?
2. Is this a synchronous invariant or an asynchronous reaction?
3. Which data is authoritative?
4. What happens on a timeout, crash or repeated request?
5. How is it tested and observed?
6. Could it be a function call instead of a distributed message?

## 11. ADRs

Written in [adr](adr/): 0001 modular monolith, 0002 HTTP layer, 0003 money representation, 0004 error format and request ids, 0005 transactional outbox. Still to write when decided:

- `0006-event-transport.md`
