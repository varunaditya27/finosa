<p align="center">
  <img src="assets/brand/finosa-readme-banner.png" alt="FinOSA" width="100%">
</p>

<h1 align="center">FinOSA</h1>

<p align="center">
  <strong>Know where you stand. See what comes next.</strong><br>
  Financial Operating System Agent: a personal-finance project built around numbers you can check.
</p>

<p align="center">
  <img alt="Status: early build" src="https://img.shields.io/badge/status-early%20build-E3B84E?style=flat-square&labelColor=143C3A">
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-1C827A?style=flat-square&labelColor=143C3A">
</p>

## Why FinOSA

Balances sit in one app, transactions in another, subscriptions in memory, goals in someone's head. A list of transactions does not explain any of it, and automated tools rarely show where a number came from.

FinOSA aims to pull that into one picture: what happened, why it matters, what is likely next, and what is safe to do. Every figure is traceable to the records behind it.

## Principles

- **Computed, not generated.** Balances, totals and rules come from tested code. An AI feature may explain a number. It never invents one.
- **Privacy by default.** Collect the minimum, keep sensitive content out of logs, and let users delete their data.
- **Corrections keep history.** Fixing a mistake never erases what was recorded before, so past totals stay explainable.
- **Grow step by step.** Start with one backend and plain, visible code. Add automation and event-driven parts only when a real need appears.

## Architecture

<p align="center">
  <img src="docs/diagrams/architecture-overview.png" alt="A React Native mobile app calls a Node.js API over HTTPS, which reads and writes PostgreSQL; a Node.js relay claims events from PostgreSQL and publishes them to Kafka, and Node.js consumers read them from Kafka and call a small Python service over HTTP." width="90%">
</p>

One mobile app, one backend and one database, plus a relay and consumer processes that publish and handle the events saved in the database, through Kafka. Built with TypeScript, Prisma, Zod and npm workspaces. The [System Architecture](docs/03-system-architecture.md) doc has the details and the reasons behind each choice.

## Status

Early build: a backend in [apps/api](apps/api) stores accounts, income and expense transactions and transfers between accounts in PostgreSQL, can import a CSV file with duplicate checks, and saves an event with each change that affects monthly totals. A relay publishes those events to Kafka, and a consumer keeps a monthly-totals table that can be checked against the ledger. The mobile app in [apps/mobile](apps/mobile) reads and writes them over the API, imports files, changes categories and checks a balance against a bank statement. Another consumer also suggests a category for each uncategorized transaction from fixed rules, and the API lets the user accept, correct or dismiss each suggestion (the app shows the guesses on their own screen). A small Python service in [ml](ml) finds repeating payments, such as a monthly subscription, and the user can confirm or dismiss each one on a second screen. People sign up with an email and a password, and each person sees only their own data. Hosting, direct bank connections and the other AI features are not built yet, and nothing here is financial advice. Do not use real financial data with this project: the known security gaps are listed in the [roadmap](docs/06-development-roadmap.md).

## Documentation

1. [Product Vision](docs/01-product-vision.md): the problem, who it is for, and what FinOSA is not
2. [Product Requirements](docs/02-product-requirements.md): scope, user journeys and testable requirements
3. [System Architecture](docs/03-system-architecture.md): components, boundaries and technology choices
4. [Domain Model and Data Design](docs/04-domain-model.md): the meaning of financial terms and the data rules
5. [Event-Driven Design](docs/05-event-driven-design.md): how events are saved and delivered reliably, with the failure drills and measurements
6. [Development and Learning Roadmap](docs/06-development-roadmap.md): milestones and what each one teaches
7. [AI and ML Design](docs/07-ai-ml-design.md): planned AI features, the Python service and how models are swapped and measured

Decision records are in [docs/adr](docs/adr).

New to a term? See the [glossary](docs/glossary.md). Logos, colors and brand guidelines are in [assets/brand](assets/brand).

## Contributing

This is a personal learning project. Questions and feedback on the design are welcome as GitHub issues. Please never post real financial data, account numbers or statements.

## License

[MIT](LICENSE)

<br>

<p align="center">
  <img src="assets/brand/finosa-mark.svg" alt="" width="40"><br>
  <sub>FinOSA &middot; From transactions to understanding.</sub>
</p>
