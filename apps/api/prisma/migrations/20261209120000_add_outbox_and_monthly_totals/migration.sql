-- CreateEnum
CREATE TYPE "outbox_status" AS ENUM ('pending', 'processing', 'delivered', 'quarantined');

-- CreateTable
CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "event_type" TEXT NOT NULL,
    "aggregate_id" UUID NOT NULL,
    "payload" JSONB NOT NULL,
    "occurred_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "available_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_until" TIMESTAMPTZ,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "status" "outbox_status" NOT NULL DEFAULT 'pending',
    "last_error_code" TEXT,

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "processed_events" (
    "consumer_name" TEXT NOT NULL,
    "event_id" UUID NOT NULL,
    "processed_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "processed_events_pkey" PRIMARY KEY ("consumer_name","event_id")
);

-- CreateTable
CREATE TABLE "monthly_totals" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "user_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "month" DATE NOT NULL,
    "category_id" UUID,
    "kind" "transaction_kind" NOT NULL,
    "total_minor" BIGINT NOT NULL,
    "transaction_count" INTEGER NOT NULL,

    CONSTRAINT "monthly_totals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "outbox_events_status_available_at_idx" ON "outbox_events"("status", "available_at");

-- AddForeignKey
ALTER TABLE "monthly_totals" ADD CONSTRAINT "monthly_totals_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "monthly_totals" ADD CONSTRAINT "monthly_totals_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "monthly_totals" ADD CONSTRAINT "monthly_totals_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- AddCheck (hand-added: Prisma cannot express CHECK constraints)
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_attempts_non_negative" CHECK ("attempts" >= 0);
ALTER TABLE "monthly_totals" ADD CONSTRAINT "monthly_totals_kind_spending" CHECK ("kind" IN ('income', 'expense'));
ALTER TABLE "monthly_totals" ADD CONSTRAINT "monthly_totals_total_non_negative" CHECK ("total_minor" >= 0);
ALTER TABLE "monthly_totals" ADD CONSTRAINT "monthly_totals_count_positive" CHECK ("transaction_count" > 0);

-- CreateIndex (hand-added: a missing category counts as one value, so uncategorised rows cannot repeat)
CREATE UNIQUE INDEX "monthly_totals_slot_key" ON "monthly_totals"("user_id", "account_id", "month", "category_id", "kind") NULLS NOT DISTINCT;
