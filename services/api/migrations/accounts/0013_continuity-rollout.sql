CREATE TABLE `continuity_assignments` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`cohort_id` text NOT NULL,
	`account_id` text NOT NULL,
	`migration_version` integer DEFAULT 2 NOT NULL,
	`prior_data` integer NOT NULL,
	`is_canary` integer DEFAULT false NOT NULL,
	`platform` text NOT NULL,
	`app_build` text NOT NULL,
	`current_app_build` text,
	`verified_app_build` text,
	`outcome` text DEFAULT 'not_started' NOT NULL,
	`verified_device_mode` text,
	`verified_after_retry` integer,
	`current_attempt_id` text,
	`attempt_count` integer DEFAULT 0 NOT NULL,
	`failed_start_count` integer DEFAULT 0 NOT NULL,
	`failed_login_count` integer DEFAULT 0 NOT NULL,
	`timed_out_attempt_count` integer DEFAULT 0 NOT NULL,
	`had_incident` integer DEFAULT false NOT NULL,
	`last_incident_class` text,
	`pre_existing_repaired_at` integer,
	`pre_existing_repair_code` text,
	`assigned_at` integer NOT NULL,
	`first_started_at` integer,
	`last_activity_at` integer,
	`verified_at` integer,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`cohort_id`) REFERENCES `continuity_cohorts`(`cohort_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `continuity_assignments_account_version_uniq` ON `continuity_assignments` (`account_id`,`migration_version`);--> statement-breakpoint
CREATE INDEX `continuity_assignments_cohort_outcome_idx` ON `continuity_assignments` (`cohort_id`,`outcome`);--> statement-breakpoint
CREATE INDEX `continuity_assignments_platform_build_idx` ON `continuity_assignments` (`platform`,`app_build`);--> statement-breakpoint
CREATE TABLE `continuity_attempts` (
	`id` text PRIMARY KEY NOT NULL,
	`assignment_id` integer NOT NULL,
	`account_id` text NOT NULL,
	`cohort_id` text NOT NULL,
	`migration_version` integer DEFAULT 2 NOT NULL,
	`attempt_number` integer NOT NULL,
	`is_retry` integer DEFAULT false NOT NULL,
	`is_recovery` integer DEFAULT false NOT NULL,
	`device_mode` text NOT NULL,
	`target_key_epoch` integer NOT NULL,
	`had_prior_data` integer NOT NULL,
	`platform` text NOT NULL,
	`app_build` text NOT NULL,
	`app_build_sort_key` text NOT NULL,
	`idempotency_key` text NOT NULL,
	`challenge` text NOT NULL,
	`probe_object_token` text NOT NULL,
	`probe_generation` integer,
	`status` text DEFAULT 'started' NOT NULL,
	`fresh_v2_login_status` text DEFAULT 'pending' NOT NULL,
	`fresh_v2_login_at` integer,
	`failed_login_count` integer DEFAULT 0 NOT NULL,
	`clean_recovery_proof_status` text DEFAULT 'not_required' NOT NULL,
	`clean_recovery_method` text,
	`clean_recovery_verified_at` integer,
	`read_revisions_status` text DEFAULT 'pending' NOT NULL,
	`read_revisions_at` integer,
	`expected_revision_count` integer,
	`observed_revision_count` integer,
	`probe_write_status` text DEFAULT 'pending' NOT NULL,
	`probe_read_status` text DEFAULT 'pending' NOT NULL,
	`probe_delete_status` text DEFAULT 'pending' NOT NULL,
	`probe_completed_at` integer,
	`membership_status` text DEFAULT 'pending' NOT NULL,
	`membership_checked_at` integer,
	`expected_membership_count` integer,
	`observed_membership_count` integer,
	`client_result_status` text DEFAULT 'pending' NOT NULL,
	`client_result_at` integer,
	`failure_code` text,
	`started_at` integer NOT NULL,
	`deadline_at` integer NOT NULL,
	`last_observed_at` integer,
	`completed_at` integer,
	FOREIGN KEY (`assignment_id`) REFERENCES `continuity_assignments`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `continuity_attempts_idempotency_uniq` ON `continuity_attempts` (`account_id`,`migration_version`,`idempotency_key`);--> statement-breakpoint
CREATE INDEX `continuity_attempts_assignment_idx` ON `continuity_attempts` (`assignment_id`,`attempt_number`);--> statement-breakpoint
CREATE INDEX `continuity_attempts_status_deadline_idx` ON `continuity_attempts` (`status`,`deadline_at`);--> statement-breakpoint
CREATE INDEX `continuity_attempts_canary_idx` ON `continuity_attempts` (`device_mode`,`had_prior_data`,`status`,`completed_at`);--> statement-breakpoint
CREATE TABLE `continuity_cohorts` (
	`cohort_id` text PRIMARY KEY NOT NULL,
	`migration_version` integer DEFAULT 2 NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`stage_order` integer,
	`planned_member_count` integer NOT NULL,
	`frozen_member_count` integer,
	`created_at` integer NOT NULL,
	`frozen_at` integer,
	`activated_at` integer,
	`completed_at` integer
);
--> statement-breakpoint
CREATE INDEX `continuity_cohorts_status_idx` ON `continuity_cohorts` (`status`);--> statement-breakpoint
CREATE INDEX `continuity_cohorts_stage_idx` ON `continuity_cohorts` (`stage_order`);--> statement-breakpoint
CREATE TABLE `continuity_incidents` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`incident_class` text NOT NULL,
	`summary_code` text NOT NULL,
	`cohort_id` text NOT NULL,
	`assignment_id` integer,
	`migration_version` integer DEFAULT 2 NOT NULL,
	`platform` text NOT NULL,
	`app_build` text NOT NULL,
	`had_prior_data` integer NOT NULL,
	`dedup_key` text NOT NULL,
	`triggered_pause` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	`acknowledged_at` integer,
	`acknowledged_code` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `continuity_incidents_dedup_uniq` ON `continuity_incidents` (`migration_version`,`incident_class`,`dedup_key`);--> statement-breakpoint
CREATE INDEX `continuity_incidents_cohort_idx` ON `continuity_incidents` (`cohort_id`,`incident_class`);--> statement-breakpoint
CREATE INDEX `continuity_incidents_ack_idx` ON `continuity_incidents` (`acknowledged_at`);--> statement-breakpoint
CREATE TABLE `continuity_observations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`scope_key` text NOT NULL,
	`observation_kind` text NOT NULL,
	`dedup_key` text NOT NULL,
	`outcome` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `continuity_observations_dedup_uniq` ON `continuity_observations` (`scope_key`,`observation_kind`,`dedup_key`);--> statement-breakpoint
CREATE TABLE `continuity_owner_alerts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`incident_id` integer NOT NULL,
	`incident_class` text NOT NULL,
	`summary_code` text NOT NULL,
	`cohort_id` text NOT NULL,
	`platform` text NOT NULL,
	`app_build` text NOT NULL,
	`had_prior_data` integer NOT NULL,
	`sticky_incident_total` integer NOT NULL,
	`dispatched_at` integer NOT NULL,
	`delivery_status` text DEFAULT 'pending' NOT NULL,
	`attempt_count` integer DEFAULT 0 NOT NULL,
	`max_attempts` integer DEFAULT 5 NOT NULL,
	`next_retry_at` integer,
	`last_attempt_at` integer,
	`delivered_at` integer,
	`last_error_code` text,
	FOREIGN KEY (`incident_id`) REFERENCES `continuity_incidents`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `continuity_owner_alerts_incident_uniq` ON `continuity_owner_alerts` (`incident_id`);--> statement-breakpoint
CREATE INDEX `continuity_owner_alerts_delivery_idx` ON `continuity_owner_alerts` (`delivery_status`,`next_retry_at`);--> statement-breakpoint
CREATE TABLE `continuity_remediations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`incident_id` integer NOT NULL,
	`remediation_code` text NOT NULL,
	`fixed_app_build` text NOT NULL,
	`fixed_app_build_sort_key` text NOT NULL,
	`remediated_at` integer NOT NULL,
	FOREIGN KEY (`incident_id`) REFERENCES `continuity_incidents`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `continuity_remediations_incident_uniq` ON `continuity_remediations` (`incident_id`);--> statement-breakpoint
CREATE INDEX `continuity_remediations_at_idx` ON `continuity_remediations` (`remediated_at`);--> statement-breakpoint
CREATE TABLE `continuity_rollout_state` (
	`id` integer PRIMARY KEY NOT NULL,
	`migration_version` integer DEFAULT 2 NOT NULL,
	`status` text DEFAULT 'disabled' NOT NULL,
	`state_version` integer DEFAULT 0 NOT NULL,
	`active_cohort_id` text,
	`stage_order` integer DEFAULT 0 NOT NULL,
	`eligible_with_data_population` integer,
	`eligible_no_data_population` integer,
	`population_frozen_at` integer,
	`min_app_build` text,
	`min_app_build_sort_key` text,
	`pause_reason` text,
	`paused_at` integer,
	`pause_incident_id` integer,
	`sticky_incident_total` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL
);
