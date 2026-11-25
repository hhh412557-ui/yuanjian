// 条目有用性反馈的写入端（PRD §8）：与全站意见箱（/api/site/feedback）是两个接口、两张表。
// 这里只收 JSON、只回一条状态：票在不在、原因是什么，前端据此点亮按钮，不做任何跳转。
import type { FastifyInstance } from "fastify";
import type { ItemFeedbackRequest } from "@yuanjian/contracts/site";
import { ItemFeedbackRejected, submitItemFeedback } from "@yuanjian/backend/site/item-feedback";
import { sendProblem } from "../http/respond.ts";

/** 只在类型对的时候取值：一个 null 的票是「取消」，一个 undefined 的票是坏请求，两者不能混。 */
function text(value: unknown, field: string): string | null | undefined {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return value;
  // 数字/对象不是「没写」：静默当成 undefined 会让一次错请求看起来像成功。
  throw new ItemFeedbackRejected(400, "invalid_request", `${field} 必须是字符串。`);
}

export function registerItemFeedback(app: FastifyInstance) {
  app.post("/api/site/items/:id/feedback", async (req, reply) => {
    try {
      const b = (req.body ?? {}) as Partial<ItemFeedbackRequest>;
      // 缺席的票不是「取消」：一个 body 里没写 vote 的请求是坏请求，不能顺手把票删掉。
      const { vote } = b;
      if (vote !== null && vote !== "useful" && vote !== "not_useful") {
        throw new ItemFeedbackRejected(400, "invalid_request", "票型只能是 useful 或 not_useful。");
      }
      const state = await submitItemFeedback({
        id: (req.params as { id: string }).id,
        voterId: typeof b.voterId === "string" ? b.voterId : "",
        vote,
        reasonCode: text(b.reasonCode, "reasonCode"),
        note: text(b.note, "note"),
        topicSlug: text(b.topicSlug, "topicSlug"),
        ip: String(req.headers["x-real-ip"] ?? req.ip ?? ""),
      });
      return reply.header("Cache-Control", "no-store").send(state);
    } catch (error) {
      if (error instanceof ItemFeedbackRejected) {
        return sendProblem(req, reply, { status: error.status, code: error.code, detail: error.message, retryAfter: error.retryAfter });
      }
      req.log.error({ err: error, path: req.url.split("?")[0] }, "item feedback failed");
      return sendProblem(req, reply, { status: 503, code: "temporarily_unavailable", detail: "暂时无法提交，请稍后再试。", retryAfter: 30 });
    }
  });
}
