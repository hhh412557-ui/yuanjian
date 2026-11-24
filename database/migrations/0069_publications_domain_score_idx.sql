-- 定制主题的榜单与取数：按档取业务分最高的一批，再把未回填的条目排在后面。
CREATE INDEX CONCURRENTLY IF NOT EXISTS publications_domain_score_idx
  ON publications (score_profile, domain_score DESC, timeline_at DESC)
  WHERE visibility = 'public' AND domain_score IS NOT NULL;
