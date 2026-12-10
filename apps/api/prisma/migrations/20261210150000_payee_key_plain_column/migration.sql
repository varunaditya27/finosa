-- A stored generated column cannot change its rules without rewriting the whole table under a lock that blocks reads and
-- writes (219 s at 10.6 million rows, doc 05 section 18). Making it a plain column kept up to date by a trigger turns a
-- rule change into two cheap steps: replace clean_payee (instant), then run the batched backfill.
-- DROP EXPRESSION keeps every stored value and the index.
ALTER TABLE "transactions" ALTER COLUMN "payee_key" DROP EXPRESSION;

-- The one place that says which rows have a key: only income and expense, never a transfer leg.
CREATE FUNCTION payee_key_of(kind transaction_kind, merchant text, description text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN kind IN ('income', 'expense') THEN clean_payee(merchant, description) END;
$$;

CREATE FUNCTION set_payee_key() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.payee_key := payee_key_of(NEW.kind, NEW.merchant, NEW.description);
  RETURN NEW;
END;
$$;

-- Fires on insert and whenever one of the three inputs is in an UPDATE's SET list. It does not fire for an update that only
-- sets payee_key, which is how the backfill can rewrite old rows without recomputing twice.
CREATE TRIGGER "transactions_set_payee_key" BEFORE INSERT OR UPDATE OF "kind", "merchant", "description" ON "transactions"
  FOR EACH ROW EXECUTE FUNCTION set_payee_key();
