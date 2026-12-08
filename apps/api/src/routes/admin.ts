// /api/admin/*: queries are GET, creation POST, edits PATCH, business commands POST.
// Every route goes through adminHandler (session + CSRF); manual changes are audited in the modules.
import { readFile } from "node:fs/promises";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { actorOf } from "@yuanjian/backend/admin/auth";
import { deleteMcpProfile, listMcpProfiles, revokeMcpProfile, rotateMcpProfile } from "@yuanjian/backend/admin/mcp-profiles";
import { navCounts } from "@yuanjian/backend/admin/navigation";
import { listAudit } from "@yuanjian/backend/audit";
import { importSelectBenchRun, listSelectBenchRuns, selectBenchRun } from "@yuanjian/backend/admin/selectbench";
import { modelsOverview, switchModel } from "@yuanjian/backend/admin/models";
import { contentChain, overrideFields, rerun, searchContent, setSeoIndexed, setVisibility } from "@yuanjian/backend/admin/content";
import { listIntelligence } from "@yuanjian/backend/admin/intelligence";
import { releasesOverview } from "@yuanjian/backend/admin/releases";
import { detachFromFact, mergeStories } from "@yuanjian/backend/events/corrections";
import { mergeEntityProfiles } from "@yuanjian/backend/editorial/entity-sync";
import { banSource, eraseFeedback, feedbackScreenshot, listFeedback, unbanSource, updateFeedback } from "@yuanjian/backend/admin/feedback";
import { exportItemFeedbackJsonl, itemFeedbackStats } from "@yuanjian/backend/admin/item-feedback";
import { requeueFailedArticles, runsOverview } from "@yuanjian/backend/admin/runs";
import { resolveDelivery } from "@yuanjian/backend/notify/deliver";
import { releaseReceipt } from "@yuanjian/backend/operations/recover";
import { replaceContactQr, setTargetEnabled, settingsOverview, updateBudget } from "@yuanjian/backend/admin/settings";
import { createSource, fetchNow, listSources, previewSource, previewStoredSource, sourceDetail, updateSource } from "@yuanjian/backend/admin/sources";
import { sendProblem } from "../http/respond.ts";
import { adminHandler } from "./admin-auth.ts";
import { bindCustomerProfile, createActivationCode, createCustomer, createCustomerUser, customerOverview, issueCustomerToken, setAccessStatus, updateGrant } from "@yuanjian/customer-access/backend";
import { partnerBindings, unbindPartnerBinding } from "@yuanjian/customer-access/partner";
import { customerMonitoring } from "@yuanjian/customer-access/monitoring";
import { updateAccessPolicy } from "@yuanjian/customer-access/policy";

// What every admin route reads its request with (the modules' admin routes too).
type Q = Record<string, string | undefined>;
export const q = (req: FastifyRequest) => req.query as Q;
export const body = <T = Record<string, unknown>>(req: FastifyRequest) => (req.body ?? {}) as T;
export const param = (req: FastifyRequest, name: string) => (req.params as Record<string, string>)[name]!;
const notFound = (req: FastifyRequest, reply: FastifyReply) => sendProblem(req, reply, { status: 404, code: "not_found", detail: "Not found." });
export const orNotFound = <T>(req: FastifyRequest, reply: FastifyReply, value: T | null) => (value === null || value === undefined ? notFound(req, reply) : value);
export const page = (req: FastifyRequest) => Math.max(1, Number(q(req).page) || 1);

function decodeImage(dataUrl: unknown): Buffer {
  const m = /^data:image\/(png|jpeg|webp);base64,(.+)$/s.exec(String(dataUrl ?? ""));
  if (!m) throw Object.assign(new Error("image must be a PNG, JPEG or WebP data URL"), { statusCode: 400 });
  return Buffer.from(m[2]!, "base64");
}

export function registerAdmin(app: FastifyInstance) {
  // Sources
  app.get("/api/admin/sources", adminHandler(async (req) => {
    const f = q(req);
    return listSources({ q: f.q, kind: f.kind, health: f.health, mode: f.mode, enabled: f.enabled as "true" | "false" | undefined, page: page(req) });
  }));
  app.post("/api/admin/sources", adminHandler(async (req, _reply, admin) => createSource(body(req), actorOf(admin))));
  app.post("/api/admin/sources/preview", adminHandler(async (req) => previewSource(body(req) as never)));
  app.get("/api/admin/sources/:id", adminHandler(async (req, reply) => orNotFound(req, reply, await sourceDetail(param(req, "id")))));
  app.patch("/api/admin/sources/:id", adminHandler(async (req, reply, admin) => {
    const b = body<{ patch: unknown; version: string; reason?: string }>(req);
    return orNotFound(req, reply, await updateSource(param(req, "id"), b, actorOf(admin)));
  }));
  app.post("/api/admin/sources/:id/preview", adminHandler(async (req, reply) => orNotFound(req, reply, await previewStoredSource(param(req, "id")))));
  app.post("/api/admin/sources/:id/fetch", adminHandler(async (req, reply, admin) => orNotFound(req, reply, await fetchNow(param(req, "id"), actorOf(admin)))));

  // Content and events
  app.get("/api/admin/intelligence", adminHandler(async (req) => listIntelligence(q(req))));
  app.get("/api/admin/content", adminHandler(async (req) => ({ rows: await searchContent(q(req).q ?? "") })));
  app.get("/api/admin/content/:id", adminHandler(async (req, reply) => orNotFound(req, reply, await contentChain(param(req, "id")))));
  app.post("/api/admin/content/:id/visibility", adminHandler(async (req, _reply, admin) => setVisibility(param(req, "id"), body(req) as never, actorOf(admin))));
  app.post("/api/admin/content/:id/seo", adminHandler(async (req, reply, admin) => orNotFound(req, reply, await setSeoIndexed(param(req, "id"), body(req) as never, actorOf(admin)))));
  app.post("/api/admin/content/:id/override", adminHandler(async (req, _reply, admin) => overrideFields(param(req, "id"), body(req) as never, actorOf(admin))));
  app.post("/api/admin/content/:id/rerun", adminHandler(async (req, reply, admin) => {
    const b = body<{ step: "extract" | "analyze" | "group" }>(req);
    const requestId = String(req.headers["idempotency-key"] ?? "");
    return orNotFound(req, reply, await rerun(param(req, "id"), b.step, requestId, actorOf(admin)));
  }));
  app.post("/api/admin/content/:id/detach", adminHandler(async (req, _reply, admin) => detachFromFact(param(req, "id"), String(body(req).reason ?? ""), actorOf(admin))));
  app.post("/api/admin/stories/merge", adminHandler(async (req, _reply, admin) => {
    const b = body<{ from: number; into: number; reason: string }>(req);
    return mergeStories(Number(b.from), Number(b.into), b.reason, actorOf(admin));
  }));

  // 主体别名合并（PRD §5.2）：把 fromSlug 并进 toSlug，引用一起搬过去，写成一条审计。
  // 自己并自己、会形成环的合并是坏请求（400）；任一侧不存在是 404。
  app.post("/api/admin/entities/merge", adminHandler(async (req, reply, admin) => {
    const b = body<{ fromSlug?: string; toSlug?: string; reason?: string }>(req);
    const result = await mergeEntityProfiles(String(b.fromSlug ?? ""), String(b.toSlug ?? ""), {
      actor: actorOf(admin), reason: b.reason ?? null, requestId: String(req.headers["idempotency-key"] ?? "") || null,
    });
    return orNotFound(req, reply, result);
  }));

  // Feedback
  app.get("/api/admin/feedback", adminHandler(async (req) => listFeedback({ status: q(req).status, q: q(req).q, page: page(req) })));
  app.patch("/api/admin/feedback/:id", adminHandler(async (req, reply, admin) => orNotFound(req, reply, await updateFeedback(Number(param(req, "id")), body(req) as never, actorOf(admin)))));
  app.post("/api/admin/feedback/:id/erase", adminHandler(async (req, reply, admin) => orNotFound(req, reply, await eraseFeedback(Number(param(req, "id")), String(body(req).reason ?? ""), actorOf(admin)))));
  app.get("/api/admin/feedback/:id/screenshot", adminHandler(async (req, reply) => {
    const file = await feedbackScreenshot(Number(param(req, "id")));
    const data = file ? await readFile(file).catch(() => null) : null;
    if (!data) return notFound(req, reply);
    const ext = file!.split(".").pop();
    return reply.type(ext === "jpeg" || ext === "jpg" ? "image/jpeg" : `image/${ext}`).send(data);
  }));
  app.post("/api/admin/feedback-bans", adminHandler(async (req, reply, admin) => {
    const b = body<{ sourceHash: string; reason: string }>(req);
    await banSource(b.sourceHash, b.reason, actorOf(admin));
    return reply.code(204).send();
  }));
  app.delete("/api/admin/feedback-bans/:hash", adminHandler(async (req, reply, admin) => {
    await unbanSource(param(req, "hash"), actorOf(admin));
    return reply.code(204).send();
  }));

  // 条目有用性反馈（PRD §3.3）：只读统计 + 校准样本下载，没有写回排序的入口。
  app.get("/api/admin/item-feedback/stats", adminHandler(async () => itemFeedbackStats()));
  app.get("/api/admin/item-feedback/export", adminHandler(async (req, reply) => {
    const { filename, lines } = await exportItemFeedbackJsonl();
    if (!lines) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "还没有可导出的反馈。" });
    return reply
      .header("Content-Type", "application/x-ndjson; charset=utf-8")
      .header("Content-Disposition", `attachment; filename="${filename}"`)
      .header("Cache-Control", "no-store")
      .send(lines);
  }));

  // Runs
  app.get("/api/admin/runs", adminHandler(async () => runsOverview()));
  app.post("/api/admin/receipts/:id/release", adminHandler(async (req, reply, admin) => orNotFound(req, reply, await releaseReceipt(Number(param(req, "id")), body(req) as never, actorOf(admin)))));
  app.post("/api/admin/deliveries/:id/resolve", adminHandler(async (req, reply, admin) => orNotFound(req, reply, await resolveDelivery(Number(param(req, "id")), body(req) as never, actorOf(admin)))));
  app.post("/api/admin/processing/requeue", adminHandler(async (req, _reply, admin) => requeueFailedArticles(body(req) as never, actorOf(admin))));

  // Settings
  app.get("/api/admin/releases", adminHandler(async () => releasesOverview()));
  app.get("/api/admin/settings", adminHandler(async () => settingsOverview()));
  app.post("/api/admin/settings/contact-qr", adminHandler(async (req, _reply, admin) => {
    const b = body<{ slot: "wechatQr" | "feishuQr"; image: string }>(req);
    return replaceContactQr({ slot: b.slot, data: decodeImage(b.image) }, actorOf(admin));
  }));
  app.post("/api/admin/notify-targets/:key", adminHandler(async (req, reply, admin) => {
    const b = body<{ enabled: boolean; reason: string }>(req);
    return orNotFound(req, reply, await setTargetEnabled(param(req, "key"), !!b.enabled, b.reason, actorOf(admin)));
  }));
  app.put("/api/admin/budgets/:service", adminHandler(async (req, _reply, admin) => updateBudget(param(req, "service"), body(req) as never, actorOf(admin))));

  // MCP topic profiles. The raw bearer token is returned only from rotate and never from list.
  app.get("/api/admin/mcp-profiles", adminHandler(async () => listMcpProfiles()));
  app.post("/api/admin/mcp-profiles/:id/revoke", adminHandler(async (req, reply, admin) => {
    const b = body<{ reason: string }>(req);
    return orNotFound(req, reply, await revokeMcpProfile(param(req, "id"), String(b.reason ?? ""), actorOf(admin)));
  }));
  app.post("/api/admin/mcp-profiles/:id/rotate", adminHandler(async (req, reply, admin) => {
    const b = body<{ reason: string }>(req);
    return orNotFound(req, reply, await rotateMcpProfile(param(req, "id"), String(b.reason ?? ""), actorOf(admin)));
  }));
  app.delete("/api/admin/mcp-profiles/:id", adminHandler(async (req, reply, admin) => {
    const b = body<{ reason: string }>(req);
    return orNotFound(req, reply, await deleteMcpProfile(param(req, "id"), String(b.reason ?? ""), actorOf(admin)));
  }));

  // Customer identity, free authorization and controlled MCP credential issuance.
  app.get("/api/admin/customer-access", adminHandler(async () => customerOverview()));
  app.put("/api/admin/customer-access/policy", adminHandler(async (req, _reply, admin) => updateAccessPolicy(body(req), actorOf(admin))));
  app.get("/api/admin/customer-access/monitoring", adminHandler(async (req) => customerMonitoring(q(req))));
  app.post("/api/admin/customer-access/customers", adminHandler(async (req, reply, admin) => reply.code(201).send(await createCustomer(body(req), actorOf(admin)))));
  app.post("/api/admin/customer-access/users", adminHandler(async (req, reply, admin) => reply.code(201).send(await createCustomerUser(body(req), actorOf(admin)))));
  app.put("/api/admin/customer-access/customers/:id/grant", adminHandler(async (req, reply, admin) =>
    orNotFound(req, reply, await updateGrant(param(req, "id"), body(req), actorOf(admin)))));
  app.patch("/api/admin/customer-access/customers/:id/status", adminHandler(async (req, reply, admin) =>
    orNotFound(req, reply, await setAccessStatus("customer", param(req, "id"), body(req), actorOf(admin)))));
  app.patch("/api/admin/customer-access/users/:id/status", adminHandler(async (req, reply, admin) =>
    orNotFound(req, reply, await setAccessStatus("user", param(req, "id"), body(req), actorOf(admin)))));
  app.post("/api/admin/customer-access/users/:id/token", adminHandler(async (req, reply, admin) => reply.code(201).send(await issueCustomerToken(param(req, "id"), body(req), actorOf(admin)))));
  app.post("/api/admin/customer-access/users/:id/activation", adminHandler(async (req, reply, admin) => reply.code(201).send(await createActivationCode(param(req, "id"), body(req), actorOf(admin)))));
  app.post("/api/admin/customer-access/users/:id/bind", adminHandler(async (req, _reply, admin) => bindCustomerProfile(param(req, "id"), body(req), actorOf(admin))));

  // Partner (元明等) 服务端直发的 key：只读查看归属，异常时人工解绑。key 明文任何时候都不出现在这里。
  app.get("/api/admin/customer-access/partner-bindings", adminHandler(async () => ({ bindings: await partnerBindings() })));
  app.delete("/api/admin/customer-access/partner-bindings/:id", adminHandler(async (req, reply, admin) => {
    const b = body<{ reason: string }>(req);
    return orNotFound(req, reply, await unbindPartnerBinding(param(req, "id"), String(b.reason ?? "")));
  }));


  // Models and evaluation
  app.get("/api/admin/models", adminHandler(async (req) => modelsOverview(Math.min(90, Number(q(req).days) || 7))));
  app.post("/api/admin/models/:capability", adminHandler(async (req, _reply, admin) => {
    const b = body<{ model: string | null; reason: string }>(req);
    return switchModel(param(req, "capability"), b.model ?? null, String(b.reason ?? ""), actorOf(admin));
  }));

  // SelectBench
  app.get("/api/admin/selectbench", adminHandler(async () => ({ runs: await listSelectBenchRuns() })));
  app.get("/api/admin/selectbench/:id", adminHandler(async (req, reply) => {
    const f = q(req);
    return orNotFound(req, reply, await selectBenchRun(param(req, "id"), { model: f.model, outcome: f.outcome, stratum: f.stratum, disagree: f.disagree === "1" }));
  }));
  app.post("/api/admin/selectbench/import", adminHandler(async (req, _reply, admin) => {
    const b = body<{ label: string; report: unknown }>(req);
    return importSelectBenchRun(b.report, String(b.label || "导入的对比运行"), actorOf(admin));
  }));

  // Attention counts for the navigation, and the audit trail.
  app.get("/api/admin/nav-counts", adminHandler(async () => navCounts()));
  app.get("/api/admin/audit", adminHandler(async (req) => listAudit({ subject: q(req).subject, action: q(req).action, page: page(req) })));
}
