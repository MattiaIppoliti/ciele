/**
 * How the console writes a date, chosen per person in Settings, Preferences.
 * Spelled out rather than asked of Intl: ICU builds disagree on "Sep" and
 * "Sept", and a server and a browser that disagree is a hydration error.
 *
 * There is no "current format" in this module: one server process answers many
 * people. Client components read `useDates()`, server ones `serverDates()`.
 * Exports, the API, the widget and emails never use a person's format.
 */
export const DATE_FORMATS = ["dmy-text", "mdy-text", "dmy", "mdy", "iso"] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];

/** A cookie, not browser storage, so the first HTML already has the right dates. */
export const DATE_FORMAT_COOKIE = "ciele.date-format";

export function parseDateFormat(raw: string | null | undefined): DateFormat {
  return DATE_FORMATS.find((format) => format === raw) ?? "dmy-text";
}

/** An ISO string, epoch milliseconds, or a Date. */
export type Instant = string | number | Date;
type Zone = "utc" | "local";
type Parts = { y: string; m: string; d: string; month: string; day: number };

export interface Dates {
  /** "26 Dec 2026". */
  day(at: Instant, zone?: Zone): string;
  /** "26 Dec", where the year goes without saying. */
  shortDay(at: Instant, zone?: Zone): string;
  /** "26 Dec 2026 07:44", 24 hours. */
  dateTime(at: Instant, zone?: Zone): string;
  /** What the date picker's text field shows and accepts. */
  inputPattern: "DD/MM/YYYY" | "MM/DD/YYYY" | "YYYY-MM-DD";
  toInput(day: string): string;
  parseInput(text: string): string | null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (value: number) => String(value).padStart(2, "0");

function read(at: Instant, zone: Zone): { parts: Parts; time: string } | null {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return null;
  // A bare day is a calendar day, not midnight somewhere: it never shifts.
  const utc = zone === "utc" || (typeof at === "string" && /^\d{4}-\d{2}-\d{2}$/.test(at));
  const [year, month, day, hours, minutes] = utc
    ? [date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), date.getUTCHours(), date.getUTCMinutes()]
    : [date.getFullYear(), date.getMonth(), date.getDate(), date.getHours(), date.getMinutes()];
  return {
    parts: { y: String(year).padStart(4, "0"), m: two(month + 1), d: two(day), month: MONTHS[month]!, day },
    time: `${two(hours)}:${two(minutes)}`,
  };
}

/** Year, month and day must exist: 30 February is refused, not rolled over. */
function isoDay(y: string, m: string, d: string): string | null {
  const value = `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value) && y !== "0000" ? value : null;
}

function build(
  full: (parts: Parts) => string,
  short: (parts: Parts) => string,
  inputPattern: Dates["inputPattern"]
): Dates {
  return {
    day: (at, zone = "utc") => {
      const value = read(at, zone);
      return value ? full(value.parts) : "";
    },
    shortDay: (at, zone = "utc") => {
      const value = read(at, zone);
      return value ? short(value.parts) : "";
    },
    dateTime: (at, zone = "utc") => {
      const value = read(at, zone);
      return value ? `${full(value.parts)} ${value.time}` : "";
    },
    inputPattern,
    toInput: (day) => {
      const value = day ? read(day, "utc") : null;
      if (!value) return "";
      const { y, m, d } = value.parts;
      return inputPattern.replace("YYYY", y).replace("MM", m).replace("DD", d);
    },
    parseInput: (text) => {
      if (inputPattern === "YYYY-MM-DD") {
        const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text.trim());
        return match ? isoDay(match[1]!, match[2]!, match[3]!) : null;
      }
      const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text.trim());
      if (!match) return null;
      return inputPattern === "MM/DD/YYYY" ? isoDay(match[3]!, match[1]!, match[2]!) : isoDay(match[3]!, match[2]!, match[1]!);
    },
  };
}

const DATES: Record<DateFormat, Dates> = {
  "dmy-text": build((p) => `${p.day} ${p.month} ${p.y}`, (p) => `${p.day} ${p.month}`, "DD/MM/YYYY"),
  "mdy-text": build((p) => `${p.month} ${p.day}, ${p.y}`, (p) => `${p.month} ${p.day}`, "MM/DD/YYYY"),
  dmy: build((p) => `${p.d}/${p.m}/${p.y}`, (p) => `${p.d}/${p.m}`, "DD/MM/YYYY"),
  mdy: build((p) => `${p.m}/${p.d}/${p.y}`, (p) => `${p.m}/${p.d}`, "MM/DD/YYYY"),
  iso: build((p) => `${p.y}-${p.m}-${p.d}`, (p) => `${p.m}-${p.d}`, "YYYY-MM-DD"),
};

/** One constant object per format, so it is safe in a dependency list. */
export function datesFor(format: DateFormat): Dates {
  return DATES[format];
}

/** "Dec 2026": a month alone reads the same in every format. */
export function monthYear(at: Instant): string {
  const value = read(at, "utc");
  return value ? `${value.parts.month} ${value.parts.y}` : "";
}
