-- Names become unique by `username_key`, the name folded in code (`usernameKey` in shared/username.ts), because SQLite's
-- lower() folds only A to Z. The column needs a default for the rows that exist; it is filled in below, before the
-- unique index is created. Hand-edited: drizzle-kit generates the column without a default or the backfill.
ALTER TABLE `users` ADD `username_key` text NOT NULL DEFAULT '';--> statement-breakpoint
-- Existing names are unique under lower() already, so this cannot make a clash. A saved name with letters outside A to Z
-- keeps the key lower() gives it (for example "Émile" stays "Émile") until it is renamed.
UPDATE `users` SET `username_key` = lower(`username`);--> statement-breakpoint
DROP INDEX `users_username_lower_unique`;--> statement-breakpoint
CREATE UNIQUE INDEX `users_username_key_unique` ON `users` (`username_key`);
