-- The room's tables, as one migration (the earlier ones were squashed into it). Every table is WITHOUT ROWID: each row is stored in
-- its primary key's index, so inserting a row writes one row instead of two, and rows written are billed. Drizzle's schema cannot
-- express this, so it is added to the generated statements by hand; a later generated migration that rebuilds one of these
-- tables must keep WITHOUT ROWID (see docs/decisions.md).
CREATE TABLE `battles` (
	`id` text PRIMARY KEY NOT NULL,
	`building_id` integer NOT NULL,
	`player1_id` text NOT NULL,
	`player2_id` text NOT NULL,
	`fighters_json` text NOT NULL,
	`rounds_json` text DEFAULT '[]' NOT NULL,
	`started_at` integer DEFAULT 0 NOT NULL,
	`round` integer DEFAULT 1 NOT NULL,
	`round_started_at` integer NOT NULL,
	`round_ends_at` integer NOT NULL,
	`hp1_half` integer NOT NULL,
	`hp2_half` integer NOT NULL,
	`action1` text,
	`action2` text,
	`status` text DEFAULT 'ACTIVE' NOT NULL,
	`uses_json` text DEFAULT '[]' NOT NULL,
	`arriver_id` text,
	`paused_at` integer
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE `items` (
	`id` integer PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`value` integer DEFAULT 0 NOT NULL,
	`owner_id` text,
	`building_id` integer
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE `match_state` (
	`id` text PRIMARY KEY NOT NULL,
	`region` text NOT NULL,
	`started_at` integer NOT NULL,
	`ends_at` integer NOT NULL,
	`status` text DEFAULT 'ACTIVE' NOT NULL,
	`results_json` text
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE `rockets` (
	`id` text PRIMARY KEY NOT NULL,
	`shooter_id` text NOT NULL,
	`shooter_name` text NOT NULL,
	`from_building` integer NOT NULL,
	`to_building` integer NOT NULL,
	`fired_at` integer NOT NULL,
	`strikes_at` integer NOT NULL
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE `roster` (
	`player_id` text PRIMARY KEY NOT NULL,
	`username` text NOT NULL,
	`attack` integer DEFAULT 0 NOT NULL,
	`defense` integer DEFAULT 0 NOT NULL,
	`stamina` integer DEFAULT 0 NOT NULL,
	`place` integer,
	`eliminated_at` integer,
	`absent_since` integer,
	`has_connected` integer DEFAULT false NOT NULL,
	`building_id` integer DEFAULT 0 NOT NULL,
	`arrived_at` integer DEFAULT 0 NOT NULL,
	`travel_to` integer,
	`departed_at` integer DEFAULT 0 NOT NULL,
	`arrives_at` integer DEFAULT 0 NOT NULL,
	`hp_half` integer DEFAULT 0 NOT NULL,
	`is_bot` integer DEFAULT false NOT NULL
) WITHOUT ROWID;
