-- 阅读侧只读 publications，评分档必须随投影一起落地，否则主题页只能回表。
ALTER TABLE publications ADD COLUMN IF NOT EXISTS score_profile text;
