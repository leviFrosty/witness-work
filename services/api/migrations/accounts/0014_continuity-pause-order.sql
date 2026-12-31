ALTER TABLE `continuity_attempts` ADD `remediation_watermark` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `continuity_rollout_state` ADD `pause_first_incident_id` integer;--> statement-breakpoint
-- Preserve safety of any already-active incident pause across the upgrade
-- without relying on timestamps: latch pause_first_incident_id to the
-- conservative lower bound (minimum existing incident id for this migration
-- version, or 1) so no in-window or clock-skewed incident (including
-- remediated-but-unreverified incidents after a manual pause) can be omitted,
-- and any subsequent incident during the same pause cannot narrow the bound.
-- Legacy continuity_attempts intentionally stay at remediation_watermark = 0
-- (no timestamp backfill) so ambiguous pre-0014 attempts cannot satisfy
-- post-remediation resume gates until genuinely rechecked post-upgrade while
-- preserving all historical verified counts and expansion gates.
UPDATE `continuity_rollout_state`
SET `pause_first_incident_id` = COALESCE(
  (
    SELECT MIN(`id`)
    FROM `continuity_incidents`
    WHERE `migration_version` = `continuity_rollout_state`.`migration_version`
  ),
  1
)
WHERE `status` = 'paused'
  AND `pause_incident_id` IS NOT NULL
  AND `pause_first_incident_id` IS NULL;