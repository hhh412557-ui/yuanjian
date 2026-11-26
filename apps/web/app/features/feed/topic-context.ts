// 这一页算哪个主题：条目反馈要带上主题，统计才分得清「哪个板块的人觉得不对」。
//
// 两个入口都指向同一个主题：主题页自己的 slug，以及与其绑定的监控看板（`/monitors/<key>`）。
// 看板页的卡片与主题页列的是同一批条目，看板上点的「没用」如果算成「没有主题」，后台看到的
// 就是一堆无主反馈。映射取自 contracts 的 `MONITOR_TOPIC_SLUGS`（那里又派生自 industry/monitors.ts），
// 页面不自己再抄一份域名。
import { MONITOR_TOPIC_SLUGS, type MonitorKey } from "@yuanjian/contracts/site";

const TOPIC_PATH = /^\/topics\/([a-z0-9-]{1,60})(?:\/|$)/;
const MONITOR_PATH = /^\/monitors\/([a-z0-9-]{1,40})(?:\/|$)/;

export function topicContextOf(pathname: string): string | null {
  const topic = TOPIC_PATH.exec(pathname)?.[1];
  if (topic) return topic;
  const monitor = MONITOR_PATH.exec(pathname)?.[1];
  if (monitor && Object.hasOwn(MONITOR_TOPIC_SLUGS, monitor)) return MONITOR_TOPIC_SLUGS[monitor as MonitorKey];
  return null;
}
