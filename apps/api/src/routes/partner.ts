// /api/partner/v1/*：合作方（元明等个人智能体产品）服务端专用的取 key 通道，不是给人点的页面。
// 鉴权是独立的一套 Partner 密钥（PARTNER_KEYS），和 MCP 的 Bearer Token 互不通用；
// 每个回答都 no-store：key 明文只在这里出现，不能被任何代理或缓存留住。
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ZodError } from "zod";
import {
  authenticatePartner, issuePartnerKey, partnerKeyStatus, partnerRateLimited, partnerRateLimit,
  partnerUsage, partnerWhoami, revokePartnerKey, rotatePartnerKey,
} from "@yuanjian/customer-access/partner";
import { sendProblem } from "../http/respond.ts";

function fail(req: FastifyRequest, reply: FastifyReply, error: unknown) {
  if (error instanceof ZodError) {
    return sendProblem(req, reply, { status: 400, code: "invalid_request",
      detail: error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`).join("; ") });
  }
  const status = (error as { statusCode?: number }).statusCode;
  const code = (error as { code?: string }).code;
  if (status && status >= 400 && status < 500) {
    return sendProblem(req, reply, { status, code: code ?? "invalid_request", detail: (error as Error).message });
  }
  req.log.error({ err: error }, "partner request failed");
  return sendProblem(req, reply, { status: 503, code: "temporarily_unavailable", detail: "Temporarily unavailable.", retryAfter: 30 });
}

export function registerPartner(app: FastifyInstance) {
  /** 每次请求先认密钥，再按合作方计数；密钥本身不进日志。 */
  const guard = (req: FastifyRequest) => {
    const partner = authenticatePartner(req.headers.authorization, req.ip);
    if (partnerRateLimited(partner.code, partnerRateLimit())) {
      throw Object.assign(new Error("调用过于频繁，请降低开卡速率。"), { statusCode: 429, code: "rate_limited" });
    }
    return partner;
  };

  // 联调用：确认密钥、来源地址、加密密钥与默认档位是否就绪。
  app.get("/api/partner/v1/whoami", async (req, reply) => {
    try {
      const partner = guard(req);
      return reply.header("Cache-Control", "no-store").send(await partnerWhoami(partner, req.ip));
    } catch (error) {
      return fail(req, reply, error);
    }
  });

  // 取 key：首次建档并签发，之后返回同一把。这是元明技术人员唯一必须调用的接口。
  app.post("/api/partner/v1/keys", { bodyLimit: 16 * 1024 }, async (req, reply) => {
    try {
      const partner = guard(req);
      return reply.header("Cache-Control", "no-store").send(await issuePartnerKey(partner.code, req.body ?? {}));
    } catch (error) {
      return fail(req, reply, error);
    }
  });

  // 查状态：不返回明文 key，用于对账和排查“用户为什么查不到情报”。
  // 标识放请求体：授权码是凭据，不进 URL，也就不进访问日志。
  app.post("/api/partner/v1/keys/status", { bodyLimit: 8 * 1024 }, async (req, reply) => {
    try {
      const partner = guard(req);
      return reply.header("Cache-Control", "no-store").send(await partnerKeyStatus(partner.code, req.body ?? {}));
    } catch (error) {
      return fail(req, reply, error);
    }
  });

  // 轮换：重装、换机、疑似泄漏。旧 key 立即失效。
  app.post("/api/partner/v1/keys/rotate", { bodyLimit: 8 * 1024 }, async (req, reply) => {
    try {
      const partner = guard(req);
      return reply.header("Cache-Control", "no-store").send(await rotatePartnerKey(partner.code, req.body ?? {}));
    } catch (error) {
      return fail(req, reply, error);
    }
  });

  // 吊销：退订、封禁。授权不动，恢复时轮换即可。
  app.post("/api/partner/v1/keys/revoke", { bodyLimit: 8 * 1024 }, async (req, reply) => {
    try {
      const partner = guard(req);
      return reply.header("Cache-Control", "no-store").send(await revokePartnerKey(partner.code, req.body ?? {}));
    } catch (error) {
      return fail(req, reply, error);
    }
  });

  // 用量：只回聚合，不回情报内容，供元明侧对账。
  app.get("/api/partner/v1/usage", async (req, reply) => {
    try {
      const partner = guard(req);
      return reply.header("Cache-Control", "no-store").send(await partnerUsage(partner.code, req.query ?? {}));
    } catch (error) {
      return fail(req, reply, error);
    }
  });
}
