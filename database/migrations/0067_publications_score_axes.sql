-- 详情页要画五轴拆解，投影一份分项省掉一次 analyses 回表。
ALTER TABLE publications ADD COLUMN IF NOT EXISTS score_axes jsonb;
