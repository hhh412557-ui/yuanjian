// Published dates as list pages, articles and JSON lists print them, read the same on every host.
import type { SourceRow } from "./types.ts";

/** The offset a source's article pages print their dates in: its detail rules' own, else its listing's. */
export function articleUtcOffset(config: SourceRow["config"]): string | undefined {
  return config.detail?.publishedAtUtcOffset ?? config.publishedAtUtcOffset;
}
/**
 * A time followed by its zone: "10:00Z", "10:00:00+08:00", "10:00:00 +0000", "10:00 PM GMT", "10:00 EST".
 * CST is no zone here: Date.parse reads US Central, Chinese pages mean China, so it is read in the source's offset.
 */
const EXPLICIT_ZONE = /\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(?:[AP]M\s*)?(?:Z|[+-]\d{2}:?\d{2}|GMT|UTC?|[EMP][SD]T|CDT)\b/i;

/**
 * Russian month names as official releases print them, genitive for a date ("16 ноября 2026") and nominative
 * in a heading. Stems are matched in order, so "март" wins over the shorter "ма" of "мая"/"май".
 */
const MONTH_STEMS: [string, number][] = [
  ["январ", 1], ["феврал", 2], ["март", 3], ["апрел", 4], ["июн", 6], ["июл", 7],
  ["август", 8], ["сентябр", 9], ["октябр", 10], ["ноябр", 11], ["декабр", 12],
  ["мая", 5], ["май", 5],
];

/**
 * Thai month names as Thai government pages print them ("17 พฤศจิกายน 2569"), full names first and the
 * dotted abbreviations after, so "มกราคม" is never read through "ม.ค.". The year is the Buddhist era,
 * 543 ahead of the Gregorian one the rest of the pipeline stores.
 */
const THAI_MONTHS: [string, number][] = [
  ["มกราคม", 1], ["กุมภาพันธ์", 2], ["มีนาคม", 3], ["เมษายน", 4], ["พฤษภาคม", 5], ["มิถุนายน", 6],
  ["กรกฎาคม", 7], ["สิงหาคม", 8], ["กันยายน", 9], ["ตุลาคม", 10], ["พฤศจิกายน", 11], ["ธันวาคม", 12],
  ["ม.ค.", 1], ["ก.พ.", 2], ["มี.ค.", 3], ["เม.ย.", 4], ["พ.ค.", 5], ["มิ.ย.", 6],
  ["ก.ค.", 7], ["ส.ค.", 8], ["ก.ย.", 9], ["ต.ค.", 10], ["พ.ย.", 11], ["ธ.ค.", 12],
];
const THAI_ERA_OFFSET = 543;


function calendarDay(y: string | number, mo: string | number, d: string | number): boolean {  const date = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
  return date.getUTCFullYear() === Number(y) && date.getUTCMonth() === Number(mo) - 1 && date.getUTCDate() === Number(d);
}

function atOffset(y: string | number, mo: string | number, d: string | number, h: string | number, mi: string | number, s: string | number, utcOffset: string): Date | null {
  if (!calendarDay(y, mo, d) || Number(h) > 23 || Number(mi) > 59 || Number(s) > 59) return null;
  const p = (n: string | number) => String(n).padStart(2, "0");
  const t = Date.parse(`${y}-${p(mo)}-${p(d)}T${p(h)}:${p(mi)}:${p(s)}${utcOffset}`);
  return Number.isFinite(t) ? new Date(t) : null;
}

/**
 * A published date as a source prints it. Date.parse is kept only where it reads the same
 * on every host: a time with its zone, and an ISO date alone (UTC midnight). Anything else it would read
 * in the server's local zone (UTC in Docker), so "2026-09-26 10:00" is read in the source's offset instead.
 */
export function parseLooseDate(value: string | null | undefined, utcOffset = "+08:00"): Date | null {
  if (!value) return null;
  const v = value.trim();
  if (!v) return null;
  // A date cell split over two nodes (the day in one, the year and month in the next) reads "22 2026-09";
  // several CMSs print it that way, and no year-month-day pattern matches it as it stands.
  const splitDay = /^(\d{1,2})\s+(\d{4})[-/.年](\d{1,2})$/.exec(v);
  if (splitDay && calendarDay(splitDay[2]!, splitDay[3]!, splitDay[1]!)) return atOffset(splitDay[2]!, splitDay[3]!, splitDay[1]!, "00", "00", "00", utcOffset);
  // Serbian customs prints "10. 11. 2026." — day and month separated by a dot and a space.
  const dottedDayFirst = /^(\d{1,2})\.\s?(\d{1,2})\.\s?(20\d{2})\.?$/.exec(v);
  if (dottedDayFirst && calendarDay(dottedDayFirst[3]!, dottedDayFirst[2]!, dottedDayFirst[1]!)) {
    return atOffset(dottedDayFirst[3]!, dottedDayFirst[2]!, dottedDayFirst[1]!, "00", "00", "00", utcOffset);
  }
  // Cyrillic month names spell the day before the month ("16 ноября 2026"): the EEC news list dates its rows so.
  const cyrillic = /^(\d{1,2})\s+([\u0400-\u04FF]+)\s+(\d{4})$/.exec(v);
  if (cyrillic) {
    const stem = MONTH_STEMS.find(([s]) => cyrillic[2]!.toLowerCase().startsWith(s));
    if (!stem || !calendarDay(cyrillic[3]!, stem[1], cyrillic[1]!)) return null;
    return atOffset(cyrillic[3]!, stem[1], cyrillic[1]!, "00", "00", "00", utcOffset);
  }
  // Thai pages spell the day before the month in Thai script and print the Buddhist era year
  // ("17 พฤศจิกายน 2569" is 2026-11-17); the row is otherwise plain day-month-year.
  const thai = /^(?:วันที่\s*)?(\d{1,2})\s+([\u0E00-\u0E7F][\u0E00-\u0E7F.]*)\s+(\d{4})$/.exec(v);
  if (thai) {
    const stem = THAI_MONTHS.find(([s]) => thai[2]!.startsWith(s));
    if (!stem) return null;
    const year = Number(thai[3]!) - THAI_ERA_OFFSET;
    if (!calendarDay(year, stem[1], thai[1]!)) return null;
    return atOffset(year, stem[1], thai[1]!, "00", "00", "00", utcOffset);
  }
  const numeric = /(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:(?:T|\s*)(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(v);
  if (numeric && !calendarDay(numeric[1]!, numeric[2]!, numeric[3]!)) return null;
  const english = /\b([a-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?[,]?\s+(\d{4})\b/i.exec(v)
    ?? /\b(\d{1,2})\s+([a-z]{3,9})\s+(\d{4})\b/i.exec(v)?.map((part, i, match) => i === 1 ? match[2]! : i === 2 ? match[1]! : part);
  if (english) {
    const month = Date.parse(`${english[1]} 1, ${english[3]} 00:00:00 GMT`);
    if (!Number.isFinite(month) || !calendarDay(english[3]!, new Date(month).getUTCMonth() + 1, english[2]!)) return null;
  }
  if (!numeric && !english) return null;
  const text = v.replace(/(\d)(st|nd|rd|th)\b/gi, "$1");
  if (EXPLICIT_ZONE.test(v) || /^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const direct = Date.parse(text);
    if (Number.isFinite(direct)) return new Date(direct);
    if (!numeric) return null;
  }
  // 2026-09-26 / 2026/09/26 / 2026-09-26T10:00 / 2026年9月26日 (+ optional time), interpreted in the given offset.
  const m = numeric;
  if (m) {
    const [, y, mo, d, h = "00", mi = "00", s = "00"] = m;
    return atOffset(y!, mo!, d!, h, mi, s, utcOffset);
  }
  // Parse English wall-clock fields in UTC so the host's daylight-saving rules cannot shift them.
  const en = Date.parse(`${text} GMT`);
  if (!Number.isFinite(en)) return null;
  const utc = new Date(en);
  return atOffset(utc.getUTCFullYear(), utc.getUTCMonth() + 1, utc.getUTCDate(), utc.getUTCHours(), utc.getUTCMinutes(), utc.getUTCSeconds(), utcOffset);
}
