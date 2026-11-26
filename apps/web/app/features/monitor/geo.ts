// 世界地图上的国家名与着色（PRD §4.4 组件 3）：名字用构建时定下的表，颜色按条数分五档。
//
// 名字为什么不用运行时的 `Intl.DisplayNames`：服务端（Node 的 ICU）与浏览器（各自版本的 ICU）
// 对少数地区的说法可能不同，SSR 的输出与客户端水合一比就露馅。表在构建时生成一次，两边读同一份，
// 认不出来的码再退回 Intl，最后退回码本身——三级兜底，界面上不会出现一个字都没有的国家。
import type { MonitorCountryCount } from "@yuanjian/contracts/site";
import { COUNTRY_NAME_EN, COUNTRY_NAME_ZH, WORLD_MAP_MARKS, WORLD_MAP_PATHS } from "./world-map.ts";

/** 地图上这个国家怎么画：有面、只有一个点，或者 Natural Earth 里没有它（只出现在排行里）。 */
export type CountryShape = "area" | "mark" | "none";

export function countryShape(code: string): CountryShape {
  const upper = code.trim().toUpperCase();
  if (upper in WORLD_MAP_PATHS) return "area";
  if (upper in WORLD_MAP_MARKS) return "mark";
  return "none";
}

let zhNames: Intl.DisplayNames | null = null;
let enNames: Intl.DisplayNames | null = null;

function viaIntl(code: string, lang: "zh" | "en"): string | null {
  try {
    if (lang === "zh") {
      zhNames ??= new Intl.DisplayNames(["zh-CN"], { type: "region" });
      return zhNames.of(code) ?? null;
    }
    enNames ??= new Intl.DisplayNames(["en"], { type: "region" });
    return enNames.of(code) ?? null;
  } catch {
    // 没有 Intl.DisplayNames 的浏览器：退回码本身。
    return null;
  }
}

/** 国家名：`zh` 给中文（悬停提示与排行用），`en` 给英文（提示里的第二行）。 */
export function countryName(code: string, lang: "zh" | "en" = "zh"): string {
  const upper = code.trim().toUpperCase();
  if (!upper) return "";
  const table = lang === "zh" ? COUNTRY_NAME_ZH : COUNTRY_NAME_EN;
  return table[upper] ?? viaIntl(upper, lang) ?? upper;
}

/**
 * 分级着色的档位（0–5）：0 是没有数据，5 是最多。用平方根压一下长尾——勒索看板里常有一个
 * 一百多条的国家，线性分档会把其余国家全压成同一档浅色。
 */
const SHADE_LEVELS = 5;

export function shadeLevel(count: number, max: number): number {
  if (count <= 0 || max <= 0) return 0;
  const scaled = Math.sqrt(count / max);
  return Math.min(SHADE_LEVELS, Math.max(1, Math.ceil(scaled * SHADE_LEVELS)));
}

/** 每一档在 accent 上的不透明度：第一档也要看得出「这个国家有 1 条」，最深一档接近实色。 */
export const SHADE_OPACITY: readonly number[] = [0, 0.2, 0.35, 0.52, 0.7, 0.88];

/** 国家条数 → 码到条数的表，供地图与排行共用一份（大小写不敏感，接口给的是大写）。 */
export function countByCountry(countries: readonly MonitorCountryCount[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const country of countries) out.set(country.code.toUpperCase(), country.count);
  return out;
}

/** 排行里的一行：码、中文名、英文名与条数。 */
export interface CountryRow {
  code: string;
  zh: string;
  en: string;
  count: number;
}

/** Top 国家排行：接口已按条数降序给，这里只把名字补上（名字取表，稳定且不随 ICU 变）。 */
export function countryRows(countries: readonly MonitorCountryCount[], limit = 8): CountryRow[] {
  return countries.slice(0, limit).map((country) => ({
    code: country.code,
    zh: countryName(country.code, "zh"),
    en: countryName(country.code, "en"),
    count: country.count,
  }));
}
