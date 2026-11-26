// 行业监控抽取任务（PRD §4.3）：一条命中勒索/关税口径的条目，抽一次结构化事实写进 monitor_facts。
//
// 独立队列而不是塞进分析任务里，是因为它只喂看板：抽取失败、超时或预算用尽，都不能让一篇已经
// 发布在网站上的文章变成「处理失败」。重试耗尽也只是那一行看板数据缺一次，下一次分析或回填脚本
// 会补上。
import type { PgBoss } from "pg-boss";
import { extractMonitorFacts } from "../editorial/monitor-extract.ts";
import { logError } from "../lib/log-error.ts";
import { QUEUES, shutdownSignal, work } from "./queue.ts";

export async function registerMonitorJobs(boss: PgBoss) {
  await work(boss, QUEUES.monitorExtract, { localConcurrency: 2, pollingIntervalSeconds: 5 }, async ({ articleId, attemptTag }) => {
    try {
      const result = await extractMonitorFacts(articleId, { attemptTag });
      return { state: result ? "extracted" : "skipped" };
    } catch (error) {
      // 部署不是这条材料的错：让 pg-boss 在重启后重试，复用已经拿到的答案。
      if (shutdownSignal.signal.aborted) throw error;
      console.warn(JSON.stringify({ level: "warn", msg: "monitor extract failed", articleId, error: logError(error) }));
      throw error;
    }
  });
}
