-- CreateEnum
CREATE TYPE "suggestion_status" AS ENUM ('pending', 'accepted', 'corrected', 'dismissed');

-- CreateTable
CREATE TABLE "category_suggestions" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "user_id" UUID NOT NULL,
    "transaction_id" UUID NOT NULL,
    "category_id" UUID NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "reason" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "model_version" TEXT NOT NULL,
    "status" "suggestion_status" NOT NULL DEFAULT 'pending',
    "chosen_category_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ,

    CONSTRAINT "category_suggestions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "category_suggestions_transaction_id_key" ON "category_suggestions"("transaction_id");

-- CreateIndex
CREATE INDEX "category_suggestions_user_id_status_idx" ON "category_suggestions"("user_id", "status");

-- AddForeignKey
ALTER TABLE "category_suggestions" ADD CONSTRAINT "category_suggestions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "category_suggestions" ADD CONSTRAINT "category_suggestions_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "category_suggestions" ADD CONSTRAINT "category_suggestions_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "category_suggestions" ADD CONSTRAINT "category_suggestions_chosen_category_id_fkey" FOREIGN KEY ("chosen_category_id") REFERENCES "categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- AddCheck (hand-added: Prisma cannot express CHECK constraints)
ALTER TABLE "category_suggestions" ADD CONSTRAINT "category_suggestions_confidence_range" CHECK ("confidence" >= 0 AND "confidence" <= 1);
ALTER TABLE "category_suggestions" ADD CONSTRAINT "category_suggestions_pending_unresolved" CHECK (("status" = 'pending') = ("resolved_at" IS NULL));
ALTER TABLE "category_suggestions" ADD CONSTRAINT "category_suggestions_corrected_has_choice" CHECK (("status" = 'corrected') = ("chosen_category_id" IS NOT NULL));
