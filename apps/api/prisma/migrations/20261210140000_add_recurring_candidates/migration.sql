-- CreateEnum
CREATE TYPE "frequency" AS ENUM ('weekly', 'monthly');

-- CreateEnum
CREATE TYPE "candidate_status" AS ENUM ('pending', 'confirmed', 'dismissed');

-- CreateTable
CREATE TABLE "recurring_candidates" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "user_id" UUID NOT NULL,
    "kind" "transaction_kind" NOT NULL,
    "payee_key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "frequency" "frequency" NOT NULL,
    "typical_amount_minor" BIGINT NOT NULL,
    "last_date" DATE NOT NULL,
    "next_expected_date" DATE NOT NULL,
    "occurrences" INTEGER NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "reason" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "model_version" TEXT NOT NULL,
    "status" "candidate_status" NOT NULL DEFAULT 'pending',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ,

    CONSTRAINT "recurring_candidates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "recurring_candidates_user_id_status_idx" ON "recurring_candidates"("user_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "recurring_candidates_user_id_kind_payee_key_key" ON "recurring_candidates"("user_id", "kind", "payee_key");

-- AddForeignKey
ALTER TABLE "recurring_candidates" ADD CONSTRAINT "recurring_candidates_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- AddCheck (hand-added: Prisma cannot express CHECK constraints)
ALTER TABLE "recurring_candidates" ADD CONSTRAINT "recurring_candidates_kind_payment" CHECK ("kind" IN ('income', 'expense'));
ALTER TABLE "recurring_candidates" ADD CONSTRAINT "recurring_candidates_confidence_range" CHECK ("confidence" >= 0 AND "confidence" <= 1);
ALTER TABLE "recurring_candidates" ADD CONSTRAINT "recurring_candidates_amount_positive" CHECK ("typical_amount_minor" > 0);
ALTER TABLE "recurring_candidates" ADD CONSTRAINT "recurring_candidates_occurrences_positive" CHECK ("occurrences" > 0);
ALTER TABLE "recurring_candidates" ADD CONSTRAINT "recurring_candidates_pending_unresolved" CHECK (("status" = 'pending') = ("resolved_at" IS NULL));
