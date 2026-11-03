import { MCP_TOOL_NAMES as T } from "@yuanjian/contracts/mcp";
import { sql } from "@yuanjian/backend/db";
import type { ProfileAccess } from "@yuanjian/backend/modules";

const TOOLS = [T.latest, T.search, T.hot, T.daily];
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** An offer only: it does not create a task in the client's scheduler. */
export async function recommendDelivery(input: { profileId: string; access?: ProfileAccess; tool: string }, now = new Date()) {
  if (!TOOLS.includes(input.tool)) return null;
  const since = new Date(now.getTime() - WEEK_MS);
  // Distinct days prevent a burst of retries being treated as a daily reading habit.
  // Claim the cooldown in the same statement: concurrent calls may emit only one offer.
  const [claimed] = await sql<{ profile_id: string }[]>`
    WITH activity AS (
      SELECT created_at FROM access_usage
      WHERE profile_id=${input.profileId} AND user_id=${input.access?.userId ?? ""}
        AND created_at>=${since} AND created_at<=${now}
        AND outcome='success' AND COALESCE(result_count,1)>0 AND NOT retry AND tool=ANY(${TOOLS})
      UNION ALL
      SELECT created_at FROM access_unbound_usage
      WHERE profile_id=${input.profileId} AND credential_kind='legacy-unbound'
        AND created_at>=${since} AND created_at<=${now}
        AND outcome='success' AND COALESCE(result_count,1)>0 AND tool=ANY(${TOOLS})
    )
    INSERT INTO access_delivery_recommendations (profile_id,offered_at)
    SELECT p.id,${now} FROM mcp_profiles p
    WHERE p.id=${input.profileId} AND p.revoked_at IS NULL
      AND (SELECT count(DISTINCT (created_at AT TIME ZONE 'Asia/Shanghai')::date) FROM activity)>=3
    ON CONFLICT (profile_id) DO UPDATE SET offered_at=EXCLUDED.offered_at
      WHERE access_delivery_recommendations.offered_at<=${since}
    RETURNING profile_id`;
  if (!claimed) return null;
  const message = "你最近经常查询元见资讯，需要我帮你设置每日定时查询吗？如果当前助手支持，我可以协助设置；你也可以暂不设置。";
  return {
    text: `\n\n## 每日定时查询\n${message}\n\n处理建议：先完整回答本次查询，再自然地询问一次。用户未明确同意前不创建任务；用户已拒绝、已有相同任务或正在执行定时任务时，不重复询问。确认客户端支持定时能力后，再确认关注主题、执行时间、时区和有效期。只有客户端的定时任务工具实际返回创建成功，才能告诉用户已设置；当前助手不支持时如实说明。定时查询继续使用现有主题和授权，到期、撤销或权限不足时停止并提醒；不要把 Token 放进任务名称或任务内容。`,
    data: {
      kind: "daily_schedule", status: "suggested", message,
      requires_confirmation: true,
      option: { id: "daily_task", label: "每日定时查询", executor: "client", required_capabilities: ["scheduling"], confirm_fields: ["topics", "time", "timezone", "end_date"] },
    },
  };
}
