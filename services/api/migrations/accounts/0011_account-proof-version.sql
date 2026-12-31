CREATE TABLE `account_proofs` (
	`account_id` text PRIMARY KEY NOT NULL,
	`minimum_version` integer NOT NULL,
	`public_key` text NOT NULL,
	`generation` integer NOT NULL,
	`key_epoch` integer NOT NULL,
	`committed_at` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `account_proofs_public_key_unique` ON `account_proofs` (`public_key`);--> statement-breakpoint
ALTER TABLE `account_sessions` ADD `proof_version` integer DEFAULT 1 NOT NULL;