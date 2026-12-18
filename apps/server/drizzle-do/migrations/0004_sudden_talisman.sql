CREATE TABLE `rockets` (
	`id` text PRIMARY KEY NOT NULL,
	`shooter_id` text NOT NULL,
	`shooter_name` text NOT NULL,
	`from_building` integer NOT NULL,
	`to_building` integer NOT NULL,
	`fired_at` integer NOT NULL,
	`strikes_at` integer NOT NULL
) WITHOUT ROWID;
