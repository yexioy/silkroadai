-- Existing customers and groups retain the original non-cascading behavior.
BEGIN;
SET LOCAL lock_timeout = '3s';
ALTER TABLE "enterprise_asset_groups" ADD COLUMN "cascade_delete" BOOLEAN NOT NULL DEFAULT false;
COMMIT;
