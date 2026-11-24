-- 专用评分档：general 之外的档名记录在分析上，便于回填与校准按档切片。
ALTER TABLE analyses ADD COLUMN IF NOT EXISTS score_profile text;
