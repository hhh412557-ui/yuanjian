// Worker process: queues and schedules for collection, processing, events, reports and ops, and the site's
// modules (site/modules/server.ts).
import { assertProductionSecrets } from "@yuanjian/backend/config";
import { closeDb } from "@yuanjian/backend/db";
import { getBoss, stopBoss, workModuleQueues } from "@yuanjian/backend/jobs/queue";
import { installModules } from "@yuanjian/backend/modules";
import { SERVER_MODULES } from "@yuanjian/site/modules/server";
import { registerContentJobs } from "@yuanjian/backend/jobs/content";
import { registerMonitorJobs } from "@yuanjian/backend/jobs/monitor";
import { registerSourceJobs } from "@yuanjian/backend/jobs/sources";
import { registerEventJobs } from "@yuanjian/backend/jobs/events";
import { registerNotifyJobs } from "@yuanjian/backend/jobs/notify";
import { registerPublicationJobs } from "@yuanjian/backend/jobs/publication";
import { registerSchedules } from "./schedules.ts";
import { ensureContentTargets } from "@yuanjian/backend/notify/deliver";
import { startHeartbeat } from "@yuanjian/backend/operations/heartbeat";

installModules(SERVER_MODULES);
assertProductionSecrets([["auth", "IMG_PROXY_SIGN_SECRET"]]);
assertProductionSecrets([
  ["auth", "POSTGRES_PASSWORD"], ["auth", "SESSION_SECRET"], ["auth", "ADMIN_PASSWORD"],
]);

await ensureContentTargets();
const boss = await getBoss();
await registerContentJobs(boss);
// 监控抽取（勒索/关税看板）与分析分开排队：它只喂看板，失败不回头影响发布链路。
await registerMonitorJobs(boss);
if (process.env.COLLECT_ENABLED === "true") await registerSourceJobs(boss);
await registerEventJobs(boss);
await registerNotifyJobs(boss);
await registerPublicationJobs(boss);
await workModuleQueues(boss);
await registerSchedules(boss);
const heartbeat = startHeartbeat("worker");
console.log(JSON.stringify({ level: "info", msg: "worker started", pid: process.pid }));

let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  const started = performance.now();
  console.log(JSON.stringify({ level: "info", msg: "worker stopping" }));
  clearInterval(heartbeat);
  await stopBoss();
  const closing = performance.now();
  await closeDb();
  console.log(JSON.stringify({ level: "info", msg: "worker stopped", elapsedMs: Math.round(performance.now() - started),
    databaseCloseMs: Math.round(performance.now() - closing) }));
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
