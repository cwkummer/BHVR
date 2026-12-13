-- The match's loot: one row per item. WITHOUT ROWID like the other room tables (see 0004 and docs/decisions.md): Drizzle cannot
-- express it, so it is added to the generated statement by hand. `battles` gets the consumables used in the current round
-- and the fighter whose arrival started the duel.
CREATE TABLE `items` (
	`id` integer PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`value` integer DEFAULT 0 NOT NULL,
	`owner_id` text,
	`building_id` integer
) WITHOUT ROWID;
--> statement-breakpoint
ALTER TABLE `battles` ADD `uses_json` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `battles` ADD `arriver_id` text;