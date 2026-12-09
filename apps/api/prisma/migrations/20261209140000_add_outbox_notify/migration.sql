-- Hand-written: Prisma cannot describe triggers.
-- Wakes a listening worker the moment outbox rows are committed. The signal only says "look at the table"; it carries
-- no data and is not a record, so a worker that misses it still finds the rows by polling.
-- FOR EACH STATEMENT: a batch insert sends one signal, not one per row.
CREATE FUNCTION notify_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('outbox', '');
  RETURN NULL;
END $$;

CREATE TRIGGER outbox_events_notify
AFTER INSERT ON outbox_events
FOR EACH STATEMENT EXECUTE FUNCTION notify_outbox();
