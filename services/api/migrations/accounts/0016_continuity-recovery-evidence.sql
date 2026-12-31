CREATE TABLE `continuity_recovery_evidence` (
	`attempt_id` text PRIMARY KEY NOT NULL,
	`probe_created` integer DEFAULT 0 NOT NULL,
	`verification_started` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`attempt_id`) REFERENCES `continuity_attempts`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "continuity_recovery_evidence_probe_created_check" CHECK("continuity_recovery_evidence"."probe_created" IN (0, 1)),
	CONSTRAINT "continuity_recovery_evidence_verification_started_check" CHECK("continuity_recovery_evidence"."verification_started" IN (0, 1))
);
--> statement-breakpoint
-- Track only newly inserted v2 returning-device recovery attempts. Pre-0016
-- attempts are intentionally never backfilled so missing evidence remains
-- unknown rather than fabricating unused status after historical pruning.
CREATE TRIGGER continuity_recovery_evidence_attempt_insert
AFTER INSERT ON continuity_attempts
WHEN NEW.migration_version = 2
  AND NEW.is_recovery = 1
  AND NEW.device_mode = 'returning_device'
BEGIN
  INSERT INTO continuity_recovery_evidence (
    attempt_id,
    probe_created,
    verification_started
  ) VALUES (
    NEW.id,
    0,
    0
  );
END;
--> statement-breakpoint
-- Atomically and irreversibly latch probe_created = 1 when a probe row is
-- inserted for an already-tracked attempt (including writes by pre-0016
-- Workers after this migration). Never inserts rows for untracked attempts.
CREATE TRIGGER continuity_recovery_evidence_probe_insert
AFTER INSERT ON continuity_probes
BEGIN
  UPDATE continuity_recovery_evidence
  SET probe_created = 1
  WHERE attempt_id = NEW.attempt_id
    AND probe_created = 0;
END;
--> statement-breakpoint
-- Reject overwriting existing evidence rows (including INSERT OR REPLACE),
-- invalid flag values, untracked attempt kinds, or claiming probe_created = 0
-- when a probe already exists.
CREATE TRIGGER continuity_recovery_evidence_guard_insert
BEFORE INSERT ON continuity_recovery_evidence
WHEN EXISTS (
    SELECT 1
    FROM continuity_recovery_evidence
    WHERE attempt_id = NEW.attempt_id
  )
  OR NEW.probe_created IS NULL
  OR NEW.verification_started IS NULL
  OR typeof(NEW.probe_created) != 'integer'
  OR typeof(NEW.verification_started) != 'integer'
  OR NEW.probe_created NOT IN (0, 1)
  OR NEW.verification_started NOT IN (0, 1)
  OR (
    NEW.probe_created = 0
    AND EXISTS (
      SELECT 1
      FROM continuity_probes
      WHERE attempt_id = NEW.attempt_id
    )
  )
  OR NOT EXISTS (
    SELECT 1
    FROM continuity_attempts
    WHERE id = NEW.attempt_id
      AND migration_version = 2
      AND is_recovery = 1
      AND device_mode = 'returning_device'
  )
BEGIN
  SELECT RAISE(ABORT, 'invalid continuity recovery evidence insert');
END;
--> statement-breakpoint
-- Guard against key mutation, invalid values, or clearing/downgrading
-- monotonic 0 -> 1 evidence flags.
CREATE TRIGGER continuity_recovery_evidence_monotonic_update
BEFORE UPDATE ON continuity_recovery_evidence
WHEN NEW.attempt_id IS NOT OLD.attempt_id
  OR NEW.probe_created IS NULL
  OR NEW.verification_started IS NULL
  OR typeof(NEW.probe_created) != 'integer'
  OR typeof(NEW.verification_started) != 'integer'
  OR NEW.probe_created NOT IN (0, 1)
  OR NEW.verification_started NOT IN (0, 1)
  OR NEW.probe_created < OLD.probe_created
  OR NEW.verification_started < OLD.verification_started
BEGIN
  SELECT RAISE(ABORT, 'immutable or monotonic continuity recovery evidence');
END;
--> statement-breakpoint
-- Guard against clearing/deleting evidence rows while the parent attempt still
-- exists. ON DELETE CASCADE from continuity_attempts still succeeds because
-- SQLite removes the parent row before firing cascaded child deletes.
CREATE TRIGGER continuity_recovery_evidence_no_direct_delete
BEFORE DELETE ON continuity_recovery_evidence
WHEN EXISTS (
  SELECT 1
  FROM continuity_attempts
  WHERE id = OLD.attempt_id
)
BEGIN
  SELECT RAISE(ABORT, 'cannot delete continuity recovery evidence for existing attempt');
END;
--> statement-breakpoint
-- A replacement can evict the original via either unique key. Protect
-- pre-0016 recovery rows too, since replacing one would fabricate evidence.
CREATE TRIGGER continuity_attempts_no_replace_tracked_evidence
BEFORE INSERT ON continuity_attempts
WHEN EXISTS (
  SELECT 1 FROM continuity_attempts
  WHERE id = NEW.id AND migration_version = 2
    AND is_recovery = 1 AND device_mode = 'returning_device'
)
BEGIN
  SELECT RAISE(ABORT, 'cannot replace tracked continuity attempt');
END;
--> statement-breakpoint
-- Preserve the Worker writers' ON CONFLICT DO NOTHING behavior when a
-- concurrent retry uses a different attempt ID for the same logical attempt.
CREATE TRIGGER continuity_attempts_deduplicate_recovery
BEFORE INSERT ON continuity_attempts
WHEN NEW.migration_version = 2 AND EXISTS (
  SELECT 1 FROM continuity_attempts
  WHERE account_id = NEW.account_id AND migration_version = NEW.migration_version
    AND idempotency_key = NEW.idempotency_key AND id <> NEW.id
    AND is_recovery = 1 AND device_mode = 'returning_device'
)
BEGIN
  SELECT RAISE(IGNORE);
END;
--> statement-breakpoint
-- Guard against mutating attempt identity or recovery classification keys
-- after insertion.
CREATE TRIGGER continuity_attempts_recovery_identity_immutable
BEFORE UPDATE OF id, account_id, idempotency_key, migration_version, is_recovery, device_mode ON continuity_attempts
WHEN NEW.id IS NOT OLD.id
  OR NEW.account_id IS NOT OLD.account_id
  OR NEW.idempotency_key IS NOT OLD.idempotency_key
  OR NEW.migration_version IS NOT OLD.migration_version
  OR NEW.is_recovery IS NOT OLD.is_recovery
  OR NEW.device_mode IS NOT OLD.device_mode
BEGIN
  SELECT RAISE(ABORT, 'immutable continuity attempt recovery identity');
END;
--> statement-breakpoint
-- Guard against mutating a probe's attempt_id key after insertion.
CREATE TRIGGER continuity_probes_attempt_id_immutable
BEFORE UPDATE OF attempt_id ON continuity_probes
WHEN NEW.attempt_id IS NOT OLD.attempt_id
BEGIN
  SELECT RAISE(ABORT, 'immutable continuity probe attempt_id');
END;
