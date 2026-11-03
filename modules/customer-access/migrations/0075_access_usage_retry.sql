ALTER TABLE access_usage ADD COLUMN IF NOT EXISTS retry boolean NOT NULL DEFAULT false;
