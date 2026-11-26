// 信息流 / 监控看板 双 Tab（PRD §4.4）：主题页与看板共用一份，两个方向都能走。
// 单独成一个文件：主题页只引它，就不会把看板的地图数据一起打进信息流的包。
import { monitorPath, topicPathOfMonitor, type MonitorKey } from "@yuanjian/contracts/site";
import { PillTabs } from "../../components/ui/Tabs";

export function MonitorTabs({ monitorKey, active, className = "" }: { monitorKey: MonitorKey; active: "feed" | "board"; className?: string }) {
  return (
    <PillTabs
      layoutId="monitor-tabs"
      label="信息流与监控看板"
      active={active}
      items={[
        { key: "feed", label: "信息流", to: topicPathOfMonitor(monitorKey), prefetch: "intent" },
        { key: "board", label: "监控看板", to: monitorPath(monitorKey), prefetch: "intent" },
      ]}
      className={className}
    />
  );
}
