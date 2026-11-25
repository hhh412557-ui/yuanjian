-- 一个访客对一条情报只有一票：ON CONFLICT 的落点，也挡住同一浏览器的重复刷数。
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS item_feedback_article_voter_uidx
  ON item_feedback (article_id, voter_hash);
