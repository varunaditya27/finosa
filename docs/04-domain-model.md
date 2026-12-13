<div align="center">

# Domain Model and Data Design

Status: built. The schema and its rules exist; this doc fixes the meaning of the terms behind them, and `apps/api/prisma/schema.prisma` is the exact version.

</div>

## 1. Purpose

Financial bugs usually begin with ambiguous concepts. Is a transfer an expense? Does a pending charge reduce the balance? What does it mean to import the same transaction twice? Settle the language first, then design tables.

## 2. Glossary

| Term | Meaning in FinOSA |
|---|---|
| **User** | The person who owns private account and transaction data |
| **Account** | A user-defined holder of money: bank account, wallet, cash |
| **Transaction** | A recorded money movement or observation, with source and status |
| **Income** | Money entering an owned account from outside |
| **Expense** | Money leaving owned accounts to an outside party |
| **Transfer** | Money moving between two owned accounts. Not income or expense |
| **Opening balance** | A starting amount with a known effective date |
| **Posted** | Confirmed, and included in derived balances and reports |
| **Pending** | Not yet confirmed; excluded from MVP balances |
| **Category** | A user-editable label for income or expenses |
| **Import batch** | One upload attempt, with its parsing and review details |
| **Source reference** | An identifier supplied by the user's data source, if any |
| **Idempotency key** | A client-supplied token that lets the server recognize a repeated command |

## 3. Invariants

1. A transaction's amount is non-negative. Its kind says which way it moves the balance. Never mix negative amounts with a separate direction field without one canonical rule.
2. Money is an amount plus an ISO currency code. v0.1 supports INR only, and the currency is still stored. Amounts are whole paise in 64-bit integers: `BIGINT` in the database, `bigint` in code, text in JSON.
3. A user cannot read or change another user's accounts or transactions.
4. A transfer produces two equal and opposite effects in the same currency, written atomically. Total money across owned accounts is unchanged.
5. `posted` and `pending` have explicit reporting rules. v0.1 uses posted only.
6. Duplicate detection is conservative. A likely match is flagged for review and never silently deleted, unless a strong import-batch identity rule applies.
7. Monthly and category totals can be reproduced from authoritative records.
8. Event handlers cannot apply a financial effect twice on replay.
9. Corrections keep their history. Changing an amount, date or account voids the original and adds a replacement. Posted transactions are never hard-deleted.

## 4. Concepts and relationships

<p align="center">
  <img src="diagrams/data-model.svg" alt="Entity-relationship diagram: users own accounts, categories, import batches, transfers and repeat candidates, and sign in through sessions; a separate table counts recent failed sign-ins; a transaction belongs to an account, may link to a category, an import batch or a transfer, and may have one category suggestion. Suggestions and repeat candidates are drawn dashed because they are guesses, not ledger facts." width="100%">
</p>

This is a conceptual diagram. A transfer is modeled as exactly two linked transaction legs, enforced by application logic and database constraints, not by the diagram's cardinality.

## 5. Fields

The schema in `apps/api/prisma/schema.prisma` is the exact version of what follows.

**`users`**
- `id` (UUID), `created_at`, `updated_at`
- `email` (unique, stored lowercase) and `password_hash` (an Argon2id string that carries its own salt and settings). Both are set or both are empty; the seeded development user has neither, so nobody can sign in as it.

**`sessions`**
- `id` (UUID), `user_id` (deleted with the user), `token_hash` (SHA-256 of the token; the token itself is never stored), `created_at`, `last_used_at`, `expires_at`
- A session ends 30 days after it was last used or 90 days after it began, whichever comes first, and when the person signs out.

**`login_attempts`**
- `id` (UUID), `email_hash` (SHA-256 of the email), `address`, `created_at`. No link to `users`, because failed tries often name emails that do not exist. Used only to count recent failures.

**`accounts`**
- `id`, `user_id`
- `name`, `type` (`bank`, `wallet`, `cash`, `other`)
- `currency` (initially `INR`)
- `opening_balance_minor`, `opening_balance_date`
- `created_at`, `updated_at`, `archived_at` (optional)

**`transactions`**
- `id`, `user_id`, `account_id`
- `kind` (`income`, `expense`, `transfer_in`, `transfer_out`)
- `amount_minor` (positive integer), `currency`
- `status` (`posted`, `voided`; `pending` is not stored in v0.1)
- `effective_date` (calendar date), `created_at`, `updated_at`
- `description`, `merchant` (sensitive, optional)
- `category_id` (nullable), `origin` (`manual`, `csv`)
- `idempotency_key` (nullable)
- `import_batch_id`, `source_reference`, `source_row` (nullable; set for imported rows)
- `transfer_id` (nullable), `replaces_id` (nullable; the voided transaction this one replaces)
- `payee_key` (computed by the database, never written by code): the payee's text reduced to lower-case letters without digits, punctuation, city names and payment-method words, taken from the merchant if there is one, else the description. Empty for transfers and for rows with no usable text. It lets the repeat detector find all payments to one payee with an index.

**`transfers`**
- `id`, `user_id`, `from_account_id`, `to_account_id`
- `amount_minor`, `currency`, `effective_date`, optional `description`, `idempotency_key` (unique per user), `created_at`
- The two legs are `transactions` rows with the same `transfer_id`: one `transfer_out` in the source account and one `transfer_in` in the destination. The database refuses a transfer to the same account, an amount of zero, a leg without a transfer (and the reverse), a leg with a category, a second leg of the same kind, and deleting a transfer that still has legs. Both legs are written in one database transaction.

**`categories`**
- `id`, `user_id`, `name`, `kind` (income or expense), optional parent ID later

**`import_batches`**
- `id`, `user_id`, `account_id`, file checksum, `idempotency_key` (unique per user), `created_at`
- Counts: rows in the file, imported, skipped (new rows the user left out), duplicates (flagged rows left out), failed (rows with errors). Every row is counted once, so the four outcome counts add up to the row count.
- A batch is written together with its transactions or not at all, so it has no state column.

**`category_suggestions`**
- `id`, `user_id`, `transaction_id` (unique: one suggestion per transaction), `category_id` (the model's guess), `confidence` (0 to 1), `reason`, `model`, `model_version`.
- `status` (pending, accepted, corrected or dismissed), `chosen_category_id` (set only when corrected), `created_at`, `resolved_at` (set exactly when the status is not pending).
- A suggestion is a guess, not a fact: no ledger table or total refers to it. See [AI and ML Design](07-ai-ml-design.md), section 11.

**`recurring_candidates`**
- `id`, `user_id`, `kind` (income or expense), `payee_key` (unique with the user and kind: one candidate per payee and direction), `label` (the latest payment's text as the user wrote it, for display).
- `frequency` (weekly or monthly), `typical_amount_minor`, `last_date`, `next_expected_date`, `occurrences`, `confidence` (0 to 1), `reason`, `model`, `model_version`.
- `status` (pending, confirmed or dismissed), `resolved_at` (set exactly when the status is not pending), `created_at`, `updated_at`.
- Like a category suggestion, a candidate is a guess: no ledger table or total refers to it. See [AI and ML Design](07-ai-ml-design.md), section 12.

Event delivery adds three tables (see [Event-Driven Design](05-event-driven-design.md) and [ADR 0005](adr/0005-transactional-outbox.md)): `outbox_events` (the events waiting to be delivered), `processed_events` (which events each consumer has handled) and `monthly_totals` (monthly income and expense per account and category, rebuilt from the ledger and never the source of truth).

## 6. Balances and reports

For one account in one currency at a report date:

```text
posted_balance = opening_balance
               + sum(posted income amounts)
               + sum(posted transfer-in amounts)
               - sum(posted expense amounts)
               - sum(posted transfer-out amounts)
```

Count only activity after the opening balance's effective cutoff. Define inclusive or exclusive date boundaries in code, and test the boundary dates.

**Example:** an account opens at ₹10,000, receives ₹2,000 income and pays a ₹1,250 expense, so the derived balance is ₹10,750. A ₹500 transfer to another owned account brings this account to ₹10,250 and leaves the combined total unchanged.

This is a derived balance, not a certified bank balance. Transactions outside the imported window, missing entries, fees and statement cutoffs can all cause differences. The balance check compares it with a balance taken from a statement: enter the statement's date and closing balance, and the app shows the balance it worked out for that day and the difference.

**Monthly reporting**
- Transactions carry a calendar date, so monthly totals group by that date with no time-zone conversion. Transactions on the same day are ordered by creation time, then by ID.
- A time zone (default `Asia/Kolkata`) is used only to decide what "today" means when pre-filling a new entry.
- The opening balance counts from its date: movements on that date and later are included.
- Report income and expenses separately. Exclude transfers from both.
- Show uncategorized expenses in an explicit `Uncategorized` bucket.

## 7. Import and duplicates

Import pipeline: upload, parse, normalize, validate, detect candidate duplicates, preview, user confirms, database transaction, summary.

Matching signals as built, strongest first:

1. A reference supplied in the file that an earlier import into the same account already used (method `reference`, high confidence).
2. The same account, direction, amount, day and normalized description as a posted transaction (method `same_details`, medium confidence). This is a heuristic and can flag legitimate repeat purchases.
3. The same details as an earlier row of the same file (method `same_in_file`, low confidence).

The file's checksum is not a signal for single rows. It tells the user that the same file was imported before, and it lets a repeated commit request be recognised.

The preview shows the method and confidence behind each suggestion; they are not stored after the import. Two identical purchases at the same shop are common, so a heuristic match must never silently discard a valid one.

An uploaded file is deleted as soon as the import finishes. Only its checksum and row counts are kept, to recognize a repeat upload.

## 8. Corrections and audit

Category and description edits change the record in place and update `updated_at`. Recording a transaction, correcting one, changing a category and committing an import each also save an outbox event in the same database transaction, so the monthly totals are updated by the worker. Changing an amount, date or account is a correction: the original is set to `voided` (kept, excluded from balances and totals) and a replacement is posted with `replaces_id` pointing to it. Nothing posted is hard-deleted, so every past total can be explained. Deleting an account is the one exception: it removes all of that user's data.

Record each transaction's origin (`manual`, `csv`, later `integration`) and use stable identifiers, so history stays explainable even if UI labels change.

## 9. Database constraints and indexes

Design targets:

- Foreign keys for ownership relations, with checks that linked rows belong to the same user.
- `CHECK (amount_minor > 0)`, added as hand-written SQL in the Prisma migration, since the classic Prisma schema file cannot express it.
- Validated currency codes.
- A transfer's source and destination accounts must differ.
- Unique `(user_id, idempotency_key)` where applicable.
- An index on `(user_id, account_id, effective_date DESC, id)` for transaction queries.
- `outbox_events` is indexed on `(status, available_at)`, the filter the relay's claim uses. `monthly_totals` is unique per user, account, month, category and kind, and treats a missing category as one value, so an uncategorized row cannot repeat. `CHECK` rules for both are hand-written in the migration.
- `category_suggestions` is unique per transaction and indexed on `(user_id, status)`. Hand-written `CHECK` rules keep confidence between 0 and 1, tie `resolved_at` to a non-pending status, and tie `chosen_category_id` to the corrected status.
- `transactions.payee_key` is a plain column kept up to date by a database trigger that calls the SQL function `clean_payee` on insert and whenever the merchant, description or kind is set. It has a partial index on `(user_id, kind, payee_key, effective_date)` for posted rows that have a key. It started as a generated column, but changing a generated column's rules rewrites the whole table under a lock that blocks all reads and writes. Changing the cleaning rules is now a migration that replaces the function (instant) followed by the batched backfill described in doc 05, section 19.
- `recurring_candidates` is unique per `(user_id, kind, payee_key)` and indexed on `(user_id, status)`. Hand-written `CHECK` rules keep the kind to income or expense, confidence between 0 and 1, the amount and the count positive, and `resolved_at` set exactly when the status is not pending.
- Category and import-batch indexes based on real query plans.
- Suitable transaction isolation for transfer legs and import commits.

The login tables carry a lowercase-email rule and a both-or-neither rule for the email and password hash as database `CHECK`s, so no code path can break them. Expired sessions and old login attempts are not yet deleted (roadmap, section 8).

## 10. Test fixtures

| Scenario | Expected behavior |
|---|---|
| ₹100.10 expense | Stored exactly as 10,010 paise |
| ₹1 transfer A to B | −100 paise in A, +100 paise in B, no net change |
| Pending ₹500 payment | Not in the posted balance |
| Same CSV uploaded twice | Duplicate candidates flagged, no silent double posting |
| Two identical real purchases | Both can be kept after review |
| Transaction re-categorized | Old category total falls, new rises, balance unchanged |
| Wrong amount corrected | Original voided and kept, replacement counted, balance changes once |
| Cross-user account ID | Rejected, with no information leaked |

## 11. Decisions made

- **Transfers:** built after the basic slice works (roadmap M4), as two linked transaction records written in one database transaction.
- **Corrections:** void and replace, as described in section 8.
- **Dates:** calendar date only; same-day order follows creation time.
- **Currency and money type:** INR only in v0.1, `BIGINT` and `bigint`.
- **Deletion:** deleting an account removes all of its data; uploaded files are not kept.
- **Balance:** calculated from the opening balance and posted movements, and labeled as calculated.
- **Events:** saved in an outbox table in the same database transaction as the change and published to Kafka by a relay ([ADR 0005](adr/0005-transactional-outbox.md), [ADR 0006](adr/0006-kafka-event-backbone.md)).

Still to write before any real user: a fuller retention and privacy policy.
