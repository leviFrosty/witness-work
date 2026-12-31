CREATE TABLE `continuity_probes` (
	`object_generation` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`attempt_id` text NOT NULL,
	`account_id` text NOT NULL,
	`migration_version` integer DEFAULT 2 NOT NULL,
	`key_epoch` integer NOT NULL,
	`committed_generation` integer NOT NULL,
	`state` text DEFAULT 'active' NOT NULL,
	`blob_b64` text,
	`blob_size` integer,
	`write_session_id` text NOT NULL,
	`written_at` integer NOT NULL,
	`read_session_id` text,
	`read_at` integer,
	`read_count` integer DEFAULT 0 NOT NULL,
	`delete_session_id` text,
	`deleted_at` integer,
	`post_delete_absence_confirmed_at` integer,
	`expires_at` integer NOT NULL,
	`expired_at` integer,
	FOREIGN KEY (`attempt_id`) REFERENCES `continuity_attempts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `continuity_probes_attempt_uniq` ON `continuity_probes` (`attempt_id`);--> statement-breakpoint
CREATE INDEX `continuity_probes_account_idx` ON `continuity_probes` (`account_id`,`migration_version`);--> statement-breakpoint
CREATE INDEX `continuity_probes_state_expires_idx` ON `continuity_probes` (`state`,`expires_at`);