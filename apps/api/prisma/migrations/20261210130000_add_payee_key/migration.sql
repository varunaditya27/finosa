-- Reduces a payee's text to a key that stays the same from month to month: lower case, letters only, and without
-- the city and payment-method words that change or add nothing. The merchant is used when there is one, else the description.
-- Changing this list or these rules is a new migration that replaces the function and the column (the table is rewritten).
CREATE FUNCTION clean_payee(merchant text, description text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT nullif(
    btrim(
      regexp_replace(
        regexp_replace(
          regexp_replace(lower(coalesce(nullif(btrim(merchant), ''), description)), '[^[:alpha:]]+', ' ', 'g'),
          '\m(upi|pos|imps|neft|rtgs|nach|ach|ecs|ref|txn|pymt|mumbai|delhi|bangalore|bengaluru|blr|chennai|hyderabad|pune|kolkata|ahmedabad|gurgaon|gurugram|noida|jaipur|kochi)\M',
          ' ', 'g'),
        ' +', ' ', 'g')),
    '');
$$;

-- Computed by the database from the row's own text, so every way of writing a transaction gets it and none can write it
-- wrongly. Only income and expense rows have a key: a transfer is not a payment to a payee.
ALTER TABLE "transactions" ADD COLUMN "payee_key" TEXT
  GENERATED ALWAYS AS (CASE WHEN "kind" IN ('income', 'expense') THEN clean_payee("merchant", "description") END) STORED;

-- The lookup the repeat detector makes: one user's posted payments to one payee, in date order.
CREATE INDEX "transactions_payee_key_idx" ON "transactions"("user_id", "kind", "payee_key", "effective_date")
  WHERE "payee_key" IS NOT NULL AND "status" = 'posted';
