-- The public web player's colours (v0.9.0): PlayerThemeDTO as JSON, NULL = the built-in defaults.
ALTER TABLE "StationSettings" ADD COLUMN "playerTheme" JSONB;
