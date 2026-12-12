-- Rebuilds the room's tables as WITHOUT ROWID tables: each row is stored in its primary key's index, so inserting a
-- row writes one row instead of two (the row and a separate index entry for the text primary key), and rows written
-- are billed. Drizzle's schema cannot express this, so the migration is written by hand; a later generated migration
-- that rebuilds one of these tables must keep WITHOUT ROWID (see docs/decisions.md).
CREATE TABLE `roster_new` (
	`player_id` text PRIMARY KEY NOT NULL,
	`username` text NOT NULL,
	`attack` integer DEFAULT 0 NOT NULL,
	`defense` integer DEFAULT 0 NOT NULL,
	`stamina` integer DEFAULT 0 NOT NULL,
	`weapon_bonus` integer DEFAULT 0 NOT NULL,
	`armor_bonus` integer DEFAULT 0 NOT NULL,
	`place` integer,
	`eliminated_at` integer,
	`absent_since` integer,
	`has_connected` integer DEFAULT false NOT NULL,
	`building_id` integer DEFAULT 0 NOT NULL,
	`arrived_at` integer DEFAULT 0 NOT NULL,
	`travel_to` integer,
	`departed_at` integer DEFAULT 0 NOT NULL,
	`arrives_at` integer DEFAULT 0 NOT NULL,
	`hp_half` integer DEFAULT 0 NOT NULL
) WITHOUT ROWID;
--> statement-breakpoint
INSERT INTO `roster_new` SELECT `player_id`, `username`, `attack`, `defense`, `stamina`, `weapon_bonus`, `armor_bonus`, `place`, `eliminated_at`, `absent_since`, `has_connected`, `building_id`, `arrived_at`, `travel_to`, `departed_at`, `arrives_at`, `hp_half` FROM `roster`;
--> statement-breakpoint
DROP TABLE `roster`;
--> statement-breakpoint
ALTER TABLE `roster_new` RENAME TO `roster`;
--> statement-breakpoint
CREATE TABLE `battles_new` (
	`id` text PRIMARY KEY NOT NULL,
	`building_id` integer NOT NULL,
	`player1_id` text NOT NULL,
	`player2_id` text NOT NULL,
	`fighters_json` text NOT NULL,
	`rounds_json` text DEFAULT '[]' NOT NULL,
	`round` integer DEFAULT 1 NOT NULL,
	`round_started_at` integer NOT NULL,
	`round_ends_at` integer NOT NULL,
	`hp1_half` integer NOT NULL,
	`hp2_half` integer NOT NULL,
	`action1` text,
	`action2` text,
	`status` text DEFAULT 'ACTIVE' NOT NULL
) WITHOUT ROWID;
--> statement-breakpoint
INSERT INTO `battles_new` SELECT `id`, `building_id`, `player1_id`, `player2_id`, `fighters_json`, `rounds_json`, `round`, `round_started_at`, `round_ends_at`, `hp1_half`, `hp2_half`, `action1`, `action2`, `status` FROM `battles`;
--> statement-breakpoint
DROP TABLE `battles`;
--> statement-breakpoint
ALTER TABLE `battles_new` RENAME TO `battles`;
--> statement-breakpoint
CREATE TABLE `match_state_new` (
	`id` text PRIMARY KEY NOT NULL,
	`region` text NOT NULL,
	`started_at` integer NOT NULL,
	`ends_at` integer NOT NULL,
	`status` text DEFAULT 'ACTIVE' NOT NULL,
	`results_json` text
) WITHOUT ROWID;
--> statement-breakpoint
INSERT INTO `match_state_new` SELECT `id`, `region`, `started_at`, `ends_at`, `status`, `results_json` FROM `match_state`;
--> statement-breakpoint
DROP TABLE `match_state`;
--> statement-breakpoint
ALTER TABLE `match_state_new` RENAME TO `match_state`;
