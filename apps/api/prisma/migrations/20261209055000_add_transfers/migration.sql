-- AlterTable
ALTER TABLE "transactions" ADD COLUMN     "transfer_id" UUID;

-- CreateTable
CREATE TABLE "transfers" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "user_id" UUID NOT NULL,
    "from_account_id" UUID NOT NULL,
    "to_account_id" UUID NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'INR',
    "effective_date" DATE NOT NULL,
    "description" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transfers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "transfers_user_id_idempotency_key_key" ON "transfers"("user_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "transactions_transfer_id_kind_key" ON "transactions"("transfer_id", "kind");

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_transfer_id_fkey" FOREIGN KEY ("transfer_id") REFERENCES "transfers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_from_account_id_fkey" FOREIGN KEY ("from_account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_to_account_id_fkey" FOREIGN KEY ("to_account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- AddCheck (hand-added: Prisma cannot express CHECK constraints)
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_amount_minor_positive" CHECK ("amount_minor" > 0);

-- AddCheck (hand-added)
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_accounts_differ" CHECK ("from_account_id" <> "to_account_id");

-- AddCheck (hand-added): a row is a transfer leg exactly when it points at a transfer
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_transfer_link" CHECK (("kind" IN ('transfer_in', 'transfer_out')) = ("transfer_id" IS NOT NULL));

-- AddCheck (hand-added): a transfer leg has no category
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_transfer_no_category" CHECK ("transfer_id" IS NULL OR "category_id" IS NULL);
