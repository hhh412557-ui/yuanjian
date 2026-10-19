ALTER TABLE reports ADD CONSTRAINT reports_kind_check CHECK (kind IN ('daily', 'security-daily', 'weekly', 'monthly')) NOT VALID;
