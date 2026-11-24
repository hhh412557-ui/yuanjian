-- 五轴分项与内容类型：两次打分取均值后的结果，用于详情页拆解与校准复盘。
ALTER TABLE analyses ADD COLUMN IF NOT EXISTS score_axes jsonb;
