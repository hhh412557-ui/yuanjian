// 评测的判定与统计：单独成文件，好让「专用档用哪个分判定」这件事能被单测钉住，而不必跑整条模型管线。
//
// 专用档不写通用 score / selected（analyze.ts：selected 恒 false、score 恒 null），所以评测必须改用
// domainScore 判定；照旧读 score 的话每一条都会被算成 reject，P/R/F1 恒为 0——这正是要防的那条。

/** 一条样本的判断结果：只有这三项参与判定。 */
export interface Judged {
  relevance: string | null;
  score: number | null;
  /** 专用档的业务分；通用档为 null。 */
  domainScore: number | null;
}

export type Gold = "select" | "reject" | "either";

export interface CaseJudgement {
  /** null 表示这一条没有判断（模型失败或前置拦截前就出错）。 */
  judged: Judged | null;
  gold: Gold;
  /** 这条样本自己的门槛（信源 tier 或专用档门槛）；扫描时改用扫描门槛。 */
  threshold: number;
}

/** 判定用的那个分：专用档是业务分，通用档是 AI 分。 */
export function decisionScore(judged: Judged, domain: boolean): number | null {
  return domain ? judged.domainScore : judged.score;
}

/** 选还是不选：相关性过了，且分数达到门槛。 */
export function predicted(judged: Judged, threshold: number, domain: boolean): boolean {
  const score = decisionScore(judged, domain);
  return judged.relevance === "pass" && score !== null && score >= threshold;
}

export interface Confusion {
  tp: number;
  fp: number;
  fn: number;
  tn: number;
  /** 标为 either 的样本：不参与分数，也不参与 P/R。 */
  either: number;
  errors: number;
}

/** 混淆矩阵；`decide` 给出这一条的预测，判定口径由调用方（含门槛）决定。 */
export function confusion(cases: ReadonlyArray<CaseJudgement>, decide: (c: CaseJudgement & { judged: Judged }) => boolean): Confusion {
  const out: Confusion = { tp: 0, fp: 0, fn: 0, tn: 0, either: 0, errors: 0 };
  for (const c of cases) {
    if (!c.judged) {
      out.errors++;
      continue;
    }
    if (c.gold === "either") {
      out.either++;
      continue;
    }
    const hit = decide({ ...c, judged: c.judged });
    const select = c.gold === "select";
    if (hit && select) out.tp++;
    else if (hit) out.fp++;
    else if (select) out.fn++;
    else out.tn++;
  }
  return out;
}

export interface Metrics {
  decisive: number;
  accuracy: number;
  precision: number;
  recall: number;
  f1: number;
  selectedRate: number;
  goldSelectRate: number;
}

export function metrics(c: Confusion): Metrics {
  const decisive = c.tp + c.fp + c.fn + c.tn;
  const precision = c.tp / Math.max(1, c.tp + c.fp);
  const recall = c.tp / Math.max(1, c.tp + c.fn);
  return {
    decisive,
    accuracy: +((c.tp + c.tn) / Math.max(1, decisive)).toFixed(3),
    precision: +precision.toFixed(3),
    recall: +recall.toFixed(3),
    f1: +((2 * precision * recall) / Math.max(1e-9, precision + recall)).toFixed(3),
    selectedRate: +((c.tp + c.fp) / Math.max(1, decisive)).toFixed(3),
    goldSelectRate: +((c.tp + c.fn) / Math.max(1, decisive)).toFixed(3),
  };
}

export interface SweepRow {
  t: number;
  acc: number;
  P: number;
  R: number;
  F1: number;
  sel: number;
}

/** 门槛扫描：换一个门槛会怎样，判定规则与主指标一致（只是门槛统一换成 t）。 */
export function sweepRows(cases: ReadonlyArray<CaseJudgement>, from: number, to: number, domain: boolean, step = 2): SweepRow[] {
  const out: SweepRow[] = [];
  for (let t = from; t <= to; t += step) {
    const c = confusion(cases, (row) => predicted(row.judged, t, domain));
    const m = metrics(c);
    out.push({ t, acc: m.accuracy, P: m.precision, R: m.recall, F1: m.f1, sel: m.selectedRate });
  }
  return out;
}
