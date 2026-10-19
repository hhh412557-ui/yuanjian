-- Expand the allowed series without rewriting any existing report or key.
ALTER TABLE reports DROP CONSTRAINT IF EXISTS reports_kind_check;
