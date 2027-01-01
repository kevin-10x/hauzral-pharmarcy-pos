-- Additive, no clinical rows copied, altered or seeded.
-- Application signs each event with a dedicated secret not stored in D1.
-- In-DB triggers are append-only defenses, not an independent immutable archive.
CREATE TABLE IF NOT EXISTS pharmacy_dha_audit_events (
 seq INTEGER PRIMARY KEY CHECK(seq>=1),
 installation_id TEXT NOT NULL,
 event_id TEXT NOT NULL UNIQUE,
 request_id TEXT NOT NULL,
 at_utc TEXT NOT NULL,
 actor_kind TEXT NOT NULL CHECK(actor_kind IN('staff','anonymous','service')),
 actor_id INTEGER,
 actor_role TEXT NOT NULL,
 action TEXT NOT NULL,
 phase TEXT NOT NULL CHECK(phase IN('attempt','outcome','mutation')),
 outcome TEXT NOT NULL CHECK(outcome IN('attempted','success','denied','failure','committed')),
 http_status INTEGER,
 target_kind TEXT NOT NULL,
 target_digest TEXT,
 record_digests TEXT NOT NULL DEFAULT '[]',
 prev_digest TEXT NOT NULL CHECK(length(prev_digest)=64),
 digest TEXT NOT NULL UNIQUE CHECK(length(digest)=64),
 CHECK((actor_kind='staff' AND actor_id IS NOT NULL) OR (actor_kind!='staff' AND actor_id IS NULL))
);
CREATE INDEX IF NOT EXISTS pharmacy_dha_audit_request ON pharmacy_dha_audit_events(request_id,seq);
CREATE TRIGGER IF NOT EXISTS pharmacy_dha_audit_insert
BEFORE INSERT ON pharmacy_dha_audit_events
BEGIN
 SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM pharmacy_installation p WHERE p.singleton=1 AND p.installation_id=NEW.installation_id AND p.enabled=1
 ) THEN RAISE(ABORT,'audit_installation_invalid') END;
 SELECT CASE WHEN NEW.seq<>COALESCE((SELECT MAX(seq)+1 FROM pharmacy_dha_audit_events),1)
   OR NEW.prev_digest<>COALESCE((SELECT digest FROM pharmacy_dha_audit_events ORDER BY seq DESC LIMIT 1),'0000000000000000000000000000000000000000000000000000000000000000')
   OR EXISTS(SELECT 1 FROM pharmacy_dha_audit_events WHERE seq=NEW.seq OR event_id=NEW.event_id OR digest=NEW.digest)
   THEN RAISE(ABORT,'audit_chain_changed') END;
END;
CREATE TRIGGER IF NOT EXISTS pharmacy_dha_audit_update
BEFORE UPDATE ON pharmacy_dha_audit_events
BEGIN
 SELECT RAISE(ABORT,'audit_append_only');
END;
CREATE TRIGGER IF NOT EXISTS pharmacy_dha_audit_delete
BEFORE DELETE ON pharmacy_dha_audit_events
BEGIN
 SELECT RAISE(ABORT,'audit_append_only');
END;
