CREATE TABLE `account_proof_guards` (
	`account_id` text PRIMARY KEY NOT NULL,
	`reserved_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
-- Only the database clock starts a reservation. Replacing one restarts the wait.
CREATE TRIGGER account_proof_guard_clock BEFORE INSERT ON account_proof_guards
WHEN NEW.reserved_at != unixepoch()
BEGIN
  SELECT RAISE(ABORT, 'invalid proof reservation time');
END;
--> statement-breakpoint
CREATE TRIGGER account_proof_guard_immutable BEFORE UPDATE ON account_proof_guards
BEGIN
  SELECT RAISE(ABORT, 'immutable proof reservation');
END;
--> statement-breakpoint
-- 900 seconds of bearer lifetime plus two 60-second clock-skew allowances.
CREATE TRIGGER account_proof_commit_window BEFORE INSERT ON account_proofs
WHEN NEW.minimum_version != 2 OR NOT EXISTS (
  SELECT 1 FROM account_proof_guards
  WHERE account_id = NEW.account_id AND reserved_at + 1020 < unixepoch()
)
BEGIN
  SELECT RAISE(ABORT, 'proof reservation not ready');
END;
