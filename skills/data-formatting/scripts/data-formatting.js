// data-formatting.js — show data the way people read it, in their locale, from one place: numbers
// with the right grouping and decimals, compact counts (48.2K, 4.8万, 48.200), money in the data's
// currency with the currency's own decimals, ratios as percent and deltas with a sign, units and
// byte sizes, durations, dates, relative times and ranges, lists that end in "and 3 others", plurals
// that never say "1 items" (and know Arabic has six forms), ordinals, columns whose decimals line up,
// and names and IDs truncated in the middle so the extension and the tail survive. A thin layer of
// presets over Intl with cached formatters. Zero dependencies.
//
//   import { formatter } from "./data-formatting.js";
//   const f = formatter({ locale: "de-DE", currency: "USD", timeZone: "Europe/Berlin" });
//   f.compact(48213)                    "48.200"          (en "48.2K", ja "4.8万")
//   f.money(1234567.891)                "1.234.567,89 $"  f.money(1234567.891, { compact: true })  "1,2 Mio. $"
//   f.percent(0.1234) · f.delta(0.0823) "12,3 %" · "+8,2 %"   (inputs are ratios, never pre-multiplied)
//   f.bytes(4404019) · f.duration(84.2) "4,4 MB" · "1 Min., 24 Sek."
//   f.relative("2026-12-20T10:00Z")     "vor 2 Stunden"   f.range(a, b) "14.–20. Dez. 2026"
//   f.plural(1, { one: "# Zeile", other: "# Zeilen" })   "1 Zeile"
//   f.list(["Ada", "Noah", "Mira", "Theo", "Amara"], { max: 2, others: n => f.plural(n, { other: "# weitere" }) })
//   truncateMiddle("q4-revenue-by-region-final-v3-approved.csv", 28)   "q4-revenue-by-r…approved.csv"
//
// Every function takes null, undefined, "" and NaN and returns the empty mark (an em dash) instead
// of "NaN", "null" or "0". Formatters are built once per locale and options and reused: building an
// Intl object costs 20–100× a format call. In the DOM, localize(root, f) formats every [data-format]
// element from its data-value, and fit(el) truncates to the element's real width.

export const EMPTY = "—";
export const PRESET = {
  /* at most 3 significant digits and at most 1 decimal: 1.2K, 48.2K, 123K, 1.2M (never 1.23K or 123.5K) */
  compact: { notation: "compact", maximumSignificantDigits: 3, maximumFractionDigits: 1, roundingPriority: "lessPrecision" },
  percent: { style: "percent", maximumFractionDigits: 1 },
  bytes: { maximumSignificantDigits: 3, maximumFractionDigits: 1, roundingPriority: "lessPrecision" },
  date: { month: "short", day: "numeric" },                       // + year when it isn't this year
  long: { dateStyle: "long" },
  time: { hour: "numeric", minute: "2-digit" },
  datetime: { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" },
  month: { month: "long", year: "numeric" },
  weekday: { weekday: "short", month: "short", day: "numeric" },
};
/* relative labels switch unit at these limits (seconds), then to the absolute date after `absoluteAfter` days */
export const RELATIVE = { now: 45, minute: 45 * 60, hour: 22 * 3600 };
const BYTES = ["byte", "kilobyte", "megabyte", "gigabyte", "terabyte", "petabyte"];
const BINARY = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];

/* ---------- cached Intl objects ---------- */
const cache = new Map();
function intl(Ctor, locale, o = {}) {
  const k = Ctor.name + "|" + locale + "|" + JSON.stringify(o);
  let v = cache.get(k);
  if (!v) {
    try { v = new Ctor(locale, o); }
    catch {                                               // an option this engine doesn't know (roundingPriority before 2022)
      const { roundingPriority, ...rest } = o;
      if (roundingPriority) delete rest.maximumSignificantDigits;
      v = new Ctor(locale, rest);
    }
    cache.set(k, v);
  }
  return v;
}
const blank = v => v == null || v === "" || (typeof v === "number" && Number.isNaN(v));
const num = v => typeof v === "bigint" ? v : typeof v === "string" ? Number(v) : v;
/* decimal strings go to Intl as they are, so "12345678901234567890.12" stays exact */
const exactly = v => typeof v === "string" && /^\s*-?\d+(\.\d+)?(e[+-]?\d+)?\s*$/i.test(v) ? v.trim() : num(v);
const toDate = v => v instanceof Date ? v : new Date(typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v + "T00:00" : v);
const hash = (forms, n) => forms.replace(/#/g, n);

/** The page's locale: <html lang>, then the browser's. Pass the same value on the server and the client. */
export function pageLocale(fallback = "en-US") {
  if (typeof document !== "undefined" && document.documentElement.lang) return document.documentElement.lang;
  if (typeof navigator !== "undefined" && navigator.language) return navigator.language;
  return fallback;
}

/**
 * formatter(opts) → f
 *   locale     BCP 47 tag ("en-US", "de-DE", "ja-JP", "ar-EG", "en-IN"); default pageLocale()
 *   currency   the data's currency (ISO 4217). It belongs to the amount, never to the viewer's locale
 *   timeZone   IANA zone dates are shown in (default: the runtime's). Set it on the server
 *   now        () => ms, for relative times, "this year" and tests
 *   empty      what blank values print (default "—")
 */
export function formatter(opts = {}) {
  const locale = opts.locale ?? pageLocale();
  const currency = opts.currency ?? "USD";
  const timeZone = opts.timeZone;
  const now = opts.now ?? (() => Date.now());
  const empty = opts.empty ?? EMPTY;
  const N = o => intl(Intl.NumberFormat, locale, o);
  const D = o => intl(Intl.DateTimeFormat, locale, timeZone ? { timeZone, ...o } : o);
  const nf = (v, o) => blank(v) ? empty : N(o).format(exactly(v));

  const f = {
    locale, currency, timeZone, empty,
    /** plain number with the locale's grouping; `digits` fixes the decimals (2 → always two) */
    number: (v, o = {}) => nf(v, "digits" in o ? { minimumFractionDigits: o.digits, maximumFractionDigits: o.digits, ...strip(o) } : { maximumFractionDigits: 2, ...o }),
    integer: (v, o = {}) => nf(v, { maximumFractionDigits: 0, ...o }),
    /** 1.2K · 48.2K · 123K · 1.2M — for KPIs, charts and counts at a glance; never in inputs or exports */
    compact: (v, o = {}) => nf(v, { ...PRESET.compact, ...o }),
    /** the amount in its own currency, with that currency's decimals (USD 2, JPY 0, KWD 3) */
    money: (v, cur = currency, o = {}) => {
      if (typeof cur === "object") { o = cur; cur = currency; }
      const base = { style: "currency", currency: cur, ...(o.accounting ? { currencySign: "accounting" } : null) };
      return nf(v, o.compact ? { ...base, ...PRESET.compact, ...strip(o) } : { ...base, ...strip(o) });
    },
    /** a ratio (0.1234) as a percent (12.3%); digits sets the decimals; atLeast: 0.001 shows tiny values as "<0.1%" */
    percent: (v, o = {}) => {
      const opts = { ...PRESET.percent, ...("digits" in o ? { minimumFractionDigits: o.digits, maximumFractionDigits: o.digits } : null), ...strip(o, ["atLeast"]) };
      if (o.atLeast && !blank(v) && num(v) > 0 && num(v) < o.atLeast) return "<" + N(opts).format(o.atLeast);   // 0.0004 → "<0.1%", never "0%"
      return nf(v, opts);
    },
    /** a change: +8.2% · −3.1% · 0% (no sign on zero, and never "-0%") */
    delta: (v, o = {}) => nf(v, { ...PRESET.percent, signDisplay: "exceptZero", ...(o.style === "decimal" ? { style: "decimal" } : null), ...strip(o, ["style"]) }),
    /** any sanctioned unit: "kilometer-per-hour", "celsius", "liter", "megabit-per-second"… */
    unit: (v, unit, o = {}) => nf(v, { style: "unit", unit, unitDisplay: "short", maximumFractionDigits: 1, ...o }),
    /** byte sizes: base 1000 (kB, MB, GB, as macOS, iOS and drive makers count) or binary: true for KiB, MiB */
    bytes: (v, o = {}) => {
      if (blank(v)) return empty;
      const n = Math.abs(num(v)), k = o.binary ? 1024 : 1000;
      let i = 0; while (i < 5 && n >= k ** (i + 1) * 0.9995) i++;
      if (o.unit != null) i = typeof o.unit === "number" ? o.unit : BYTES.indexOf(o.unit);
      const x = num(v) / k ** i;
      if (o.binary) return N({ ...PRESET.bytes, ...strip(o, ["binary", "unit"]) }).format(x) + " " + BINARY[i];
      return N({ style: "unit", unit: BYTES[i], unitDisplay: i ? "short" : "long", ...(i ? PRESET.bytes : { maximumFractionDigits: 0 }), ...strip(o, ["binary", "unit"]) }).format(x);
    },
    /** seconds → "1m 24s" · "2h 3m" · "4.2s" · "380ms"; the two largest units; style "clock" → "1:24" */
    duration: (v, o = {}) => duration(f, N, locale, v, o),
    /** a date with the year only when it isn't this year; preset: date, long, time, datetime, month, weekday, or Intl options */
    date: (v, preset = "date", o = {}) => {
      if (blank(v)) return empty;
      const d = toDate(v); if (Number.isNaN(+d)) return empty;
      const p = typeof preset === "string" ? PRESET[preset] : preset;
      const withYear = ("month" in p && !("year" in p) && o.year !== "never" && (o.year === "always" || yearOf(d, D) !== yearOf(new Date(now()), D))) ? { year: "numeric" } : null;
      return D({ ...p, ...withYear, ...strip(o, ["year"]) }).format(d);
    },
    time: v => f.date(v, "time"),
    dateTime: v => f.date(v, "datetime"),
    /** "now" · "4 min ago" · "2 hours ago" · "yesterday" · "in 3 days", then the date after absoluteAfter days (7) */
    relative: (v, o = {}) => {
      if (blank(v)) return empty;
      const d = toDate(v), s = (+d - now()) / 1000, a = Math.abs(s);
      const R = intl(Intl.RelativeTimeFormat, locale, { numeric: "auto", style: o.style ?? "long" });
      if (a < RELATIVE.now) return R.format(0, "second");
      if (a < RELATIVE.minute) return R.format(Math.round(s / 60), "minute");
      if (a < RELATIVE.hour) return R.format(Math.round(s / 3600), "hour");
      const days = calendarDays(d, new Date(now()), D);                     // calendar days in the zone, not 24 h blocks
      if (Math.abs(days) < (o.absoluteAfter ?? 7)) return R.format(days, "day");
      return f.date(d, o.preset ?? "date");
    },
    /** a range of numbers, money, percents or dates, joined by the locale ("3–5", "$1.2K–$3.4K", "Dec 14 – 20, 2026") */
    range: (a, b, kind = a instanceof Date || typeof a === "string" ? "date" : "number", o = {}) => {
      if (blank(a) || blank(b)) return blank(a) ? (blank(b) ? empty : f[kindFn(kind)](b, o)) : f[kindFn(kind)](a, o);
      if (kind === "date") {
        const p = typeof o.preset === "string" ? PRESET[o.preset] : o.preset ?? { month: "short", day: "numeric", year: "numeric" };
        return D(p).formatRange(toDate(a), toDate(b));
      }
      const opts = kind === "money" ? { style: "currency", currency: o.currency ?? currency, ...(o.compact ? PRESET.compact : null) }
        : kind === "percent" ? PRESET.percent : kind === "compact" ? PRESET.compact : { maximumFractionDigits: 2 };
      const F = N(opts);
      return F.formatRange ? F.formatRange(num(a), num(b)) : F.format(num(a)) + "–" + F.format(num(b));
    },
    /** "Ada, Noah, and Mira" · with max: "Ada, Noah, and 3 others" (never "and 1 other": the name fits in its place) */
    list: (items, o = {}) => {
      const xs = (items ?? []).filter(x => !blank(x)).map(String);
      if (!xs.length) return empty;
      const max = o.max ?? Infinity, L = intl(Intl.ListFormat, locale, { type: o.type ?? "conjunction", style: o.style ?? "long" });
      if (xs.length <= max + 1) return L.format(xs);
      const rest = xs.length - max;                                                  // "N others" is a message: English by default, "+N" elsewhere
      const others = o.others ? o.others(rest) : /^en\b/.test(locale) ? f.plural(rest, { one: "# other", other: "# others" }) : "+" + f.integer(rest);
      return L.format([...xs.slice(0, max), others]);
    },
    /** picks the plural form for n with Intl.PluralRules; "#" is n formatted. Keys: "=0" (exact), zero, one, two, few, many, other */
    plural: (n, forms, o = {}) => {
      if (blank(n)) return empty;
      const x = num(n), exact = forms["=" + x];
      const shown = o.format ? o.format(x) : f.number(x, o);
      if (exact != null) return hash(exact, shown);
      const cat = intl(Intl.PluralRules, locale, o.type ? { type: o.type } : {}).select(x);
      return hash(forms[cat] ?? forms.other, shown);
    },
    /** 1st, 2nd, 3rd, 4th, 21st, 112th: forms per ordinal category (English by default; pass the locale's forms) */
    ordinal: (n, forms) => !forms && !/^en\b/.test(locale) ? f.integer(n)
      : f.plural(n, forms ?? { one: "#st", two: "#nd", few: "#rd", other: "#th" }, { type: "ordinal", format: x => f.integer(x) }),
    /** formatToParts of any kind, for styling a currency symbol, a unit or the decimals on their own */
    parts: (kind, v, ...rest) => {
      const o = partsOpts(f, kind, rest);
      return blank(v) ? [{ type: "literal", value: empty }] : N(o).formatToParts(num(v));
    },
    /** the full, exact value, for a title, a tooltip, aria-label or copy */
    exact: (v, kind = "number") => kind === "money" ? f.money(v) : kind === "percent" ? f.percent(v, { maximumFractionDigits: 4 }) : kind === "date" ? f.date(v, { dateStyle: "full", timeStyle: "short" }) : f.number(v, { maximumFractionDigits: 20 }),
    /** a column of values with one number of decimals and one unit, so the points stack (see The style) */
    column: (values, kind = "number", o = {}) => column(f, N, values, kind, o),
  };
  return f;
}
const strip = (o, more = []) => { const r = { ...o }; for (const k of ["digits", "compact", "accounting", ...more]) delete r[k]; return r; };
const kindFn = k => ({ money: "money", percent: "percent", compact: "compact", date: "date", bytes: "bytes" })[k] ?? "number";
function partsOpts(f, kind, rest) {
  if (kind === "money") return { style: "currency", currency: typeof rest[0] === "string" ? rest[0] : f.currency, ...(rest.find(x => typeof x === "object")?.compact ? PRESET.compact : null) };
  if (kind === "percent" || kind === "delta") return { ...PRESET.percent, ...(kind === "delta" ? { signDisplay: "exceptZero" } : null) };
  if (kind === "compact") return PRESET.compact;
  if (kind === "unit") return { style: "unit", unit: rest[0], maximumFractionDigits: 1 };
  return { maximumFractionDigits: 2 };
}
const yearOf = (d, D) => D({ year: "numeric" }).formatToParts(d).find(p => p.type === "year")?.value;
/* whole calendar days between two instants in the formatter's zone (so 23:00 yesterday is "yesterday") */
function calendarDays(a, b, D) {
  const day = d => { const p = Object.fromEntries(D({ year: "numeric", month: "numeric", day: "numeric", numberingSystem: "latn" }).formatToParts(d).map(x => [x.type, x.value])); return Date.UTC(+p.year, p.month - 1, +p.day); };
  return Math.round((day(a) - day(b)) / 86400000);
}

/* ---------- durations ---------- */
const UNITS = [["hours", 3600], ["minutes", 60], ["seconds", 1]];
function duration(f, N, locale, v, o) {
  if (blank(v)) return f.empty;
  let s = typeof v === "object" ? (v.hours ?? 0) * 3600 + (v.minutes ?? 0) * 60 + (v.seconds ?? 0) + (v.milliseconds ?? 0) / 1000 + (v.days ?? 0) * 86400 : num(v);
  const sign = s < 0 ? "-" : ""; s = Math.abs(s);
  const style = o.style ?? (/^de\b/.test(locale) ? "short" : "narrow");          // German narrow mixes "2h" with "3 Min."
  if (style === "clock") {                                      // media: 1:24 · 1:02:03, digits in the locale's numbering system
    const t = Math.round(s), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, sec = t % 60, two = N({ minimumIntegerDigits: 2 }), one = N({});
    return sign + (h ? one.format(h) + ":" + two.format(m) : one.format(m)) + ":" + two.format(sec);
  }
  if (s < 1) return sign + N({ style: "unit", unit: "millisecond", unitDisplay: style, maximumFractionDigits: 0 }).format(Math.round(s * 1000));
  if (s < 10 && s % 1) return sign + N({ style: "unit", unit: "second", unitDisplay: style, maximumFractionDigits: 1 }).format(s);
  const days = Math.floor(s / 86400); let rest = Math.round(s - days * 86400);
  const parts = days ? [["days", days]] : [];
  for (const [u, k] of UNITS) { const q = Math.floor(rest / k); rest -= q * k; if (q || (!parts.length && u === "seconds")) parts.push([u, q]); }
  const top = parts.filter(([, q]) => q).slice(0, o.units ?? 2);
  const shown = top.length ? top : [["seconds", 0]];
  if (typeof Intl.DurationFormat === "function") return sign + intl(Intl.DurationFormat, locale, { style }).format(Object.fromEntries(shown));
  const L = intl(Intl.ListFormat, locale, { type: "unit", style });
  return sign + L.format(shown.map(([u, q]) => N({ style: "unit", unit: u.slice(0, -1), unitDisplay: style }).format(q)));
}

/* ---------- columns ---------- */
function column(f, N, values, kind, o) {
  const xs = values.map(v => blank(v) ? null : num(v));
  const live = xs.filter(v => v != null);
  if (kind === "bytes") {                                       // one unit for the column, from its median; the unit goes in the header
    const k = o.binary ? 1024 : 1000, sorted = [...live].sort((a, b) => a - b), mid = sorted[sorted.length >> 1] ?? 0;
    let i = 0; while (i < 5 && Math.abs(mid) >= k ** (i + 1)) i++;
    const digits = Math.min(o.maxDigits ?? 1, Math.max(0, ...live.map(v => decimalsNeeded(v / k ** i, o.maxDigits ?? 1))));
    const F = N({ minimumFractionDigits: digits, maximumFractionDigits: digits });
    const unit = o.binary ? BINARY[i] : N({ style: "unit", unit: BYTES[i], unitDisplay: i ? "short" : "long" }).formatToParts(1).filter(p => p.type === "unit").map(p => p.value).join("");
    return { values: xs.map(v => v == null ? f.empty : F.format(v / k ** i)), unit };
  }
  const scale = kind === "percent" ? 100 : 1, max = o.maxDigits ?? (kind === "percent" ? 1 : 2);
  const digits = kind === "money" ? undefined : Math.min(max, Math.max(0, ...live.map(v => decimalsNeeded(v * scale, max))));
  const base = kind === "money" ? { style: "currency", currency: o.currency ?? f.currency } : kind === "percent" ? { style: "percent" } : {};
  const F = N({ ...base, ...(digits == null ? null : { minimumFractionDigits: digits, maximumFractionDigits: digits }) });
  return { values: xs.map(v => v == null ? f.empty : F.format(v)), digits };
}
function decimalsNeeded(v, max) {
  for (let d = 0; d < max; d++) if (Math.abs(Math.round(v * 10 ** d) - v * 10 ** d) < 1e-9 * 10 ** d) return d;
  return max;
}

/* ---------- truncation ---------- */
const EXT = /(\.[a-z0-9]{1,6}){1,2}$/i;
const seg = typeof Intl !== "undefined" && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
const graphemes = s => seg ? [...seg.segment(s)].map(x => x.segment) : [...s];

/** cut the middle, keep the start and the end (and a file's extension): "q4-revenue-by-r…approved.csv" */
export function truncateMiddle(text, max, o = {}) {
  const g = graphemes(String(text ?? ""));
  if (g.length <= max) return g.join("");
  const ext = o.keepExtension === false ? "" : (String(text).match(EXT)?.[0] ?? "");
  let tail = Math.max(ext.length, Math.round((max - 1) * (o.tail ?? 0.4)));
  let head = Math.max(1, max - 1 - tail);
  /* cut at a word boundary (- _ . / space) when one is within 5 characters of the tail's start or 3 of the head's end */
  const SEP = /[-_./\s]/, n = g.length;
  for (const k of [0, 1, -1, 2, -2, 3, -3, 4, 5]) {
    const t = tail + k;
    if (t >= Math.max(1, ext.length) && max - 1 - t >= 1 && SEP.test(g[n - t - 1])) { tail = t; head = max - 1 - t; break; }
  }
  for (let k = 0; k <= 3 && head - k > 1; k++) if (SEP.test(g[head - k])) { head -= k; break; }
  return g.slice(0, head).join("").replace(/[-_.\s]+$/, "") + "…" + g.slice(n - tail).join("").trimStart();
}
/** IDs and hashes: the prefix and the last characters people compare: "inv_8f3a…c91e" */
export function truncateId(id, o = {}) {
  const s = String(id ?? ""), head = o.head ?? 4, tail = o.tail ?? 4;
  const prefix = s.match(/^[a-z]+_/i)?.[0] ?? "";
  return s.length <= prefix.length + head + tail + 1 ? s : s.slice(0, prefix.length + head) + "…" + s.slice(-tail);
}

/* ---------- DOM ---------- */
let canvas, styled;
function css() {
  if (styled || typeof document === "undefined") return;
  styled = document.createElement("style");
  styled.textContent = ".df-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}"
    + ":where([data-truncate]){display:block;min-width:0;overflow:hidden;white-space:nowrap}";
  document.head.prepend(styled);
}
function width(text, font) {
  canvas ??= document.createElement("canvas").getContext("2d");
  canvas.font = font; return canvas.measureText(text).width;
}
/**
 * fit(el, { mode: "middle" | "end", text }) — truncate el's text to its own width, measured with its own font.
 * The full text stays for screen readers and copy (data-full, a visually hidden copy). Returns whether it was cut.
 */
export function fit(el, o = {}) {
  css();
  const full = o.text ?? el.dataset.full ?? el.textContent;
  el.dataset.full = full;
  const cs = getComputedStyle(el), font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} / ${cs.lineHeight} ${cs.fontFamily}`;
  const box = cs.display === "inline" ? el.parentElement : el, bs = box === el ? cs : getComputedStyle(box);   // an inline span measures its parent
  const avail = box.clientWidth - parseFloat(bs.paddingLeft) - parseFloat(bs.paddingRight);
  const letter = parseFloat(cs.letterSpacing) || 0, w = s => width(s, font) + letter * s.length;
  let shown = full;
  if (avail > 0 && w(full) > avail) {
    const g = graphemes(full); let lo = 1, hi = g.length;
    const cut = n => (o.mode ?? el.dataset.truncate ?? "middle") === "end" ? g.slice(0, n).join("").trimEnd() + "…" : truncateMiddle(full, n, o);
    while (lo < hi) { const m = (lo + hi + 1) >> 1; w(cut(m)) <= avail ? lo = m : hi = m - 1; }
    shown = cut(lo);
  }
  const cutOff = shown !== full;
  el.replaceChildren(cutOff ? Object.assign(document.createElement("span"), { textContent: shown, ariaHidden: "true" }) : document.createTextNode(full));
  if (cutOff) el.append(Object.assign(document.createElement("span"), { className: "df-sr", textContent: full }));
  el.toggleAttribute("data-cut", cutOff);
  return cutOff;
}
/** fit every [data-truncate] under root now and whenever its width changes → { refresh, destroy } */
export function fitAll(root = document, o = {}) {
  const els = () => [...root.querySelectorAll(o.selector ?? "[data-truncate]")];
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(es => es.forEach(e => fit(e.target, o))) : null;
  const refresh = () => els().forEach(el => { fit(el, o); ro?.observe(el); });
  refresh();
  return { refresh, destroy: () => ro?.disconnect() };
}
/** paint(el, parts) — formatToParts as spans with data-part="currency" | "unit" | "compact" | "fraction"…, to style them */
export function paint(el, parts) {
  el.replaceChildren(...parts.map(p => {
    if (p.type === "integer" || p.type === "group" || (p.type === "literal" && !p.value.trim())) return document.createTextNode(p.value);
    const s = document.createElement("span"); s.textContent = p.value; s.dataset.part = p.type; return s;
  }));
  return el;
}
/**
 * localize(root, f) — format every [data-format] element from its data-value:
 *   number · integer · compact · money · percent · delta · bytes · duration · date · time · datetime · relative · unit
 *   data-currency, data-unit, data-preset, data-digits refine it. Compact and relative values get the exact
 *   value in a title. <data value> and <time datetime> keep the machine value.
 */
export function localize(root, f, o = {}) {
  for (const el of root.querySelectorAll("[data-format]")) {
    const kind = el.dataset.format, v = el.dataset.value ?? el.getAttribute("value") ?? el.getAttribute("datetime");
    const extra = el.dataset.digits != null ? { digits: +el.dataset.digits } : {};
    const text = kind === "money" ? f.money(v, el.dataset.currency ?? f.currency, { ...extra, compact: "compact" in el.dataset })
      : kind === "unit" ? f.unit(v, el.dataset.unit)
      : kind === "date" ? f.date(v, el.dataset.preset ?? "date")
      : kind === "range" ? f.range(v, el.dataset.end, el.dataset.kind)
      : (f[kind] ?? f.number)(v, extra);
    el.textContent = text;
    if (o.titles !== false && (kind === "compact" || kind === "relative" || "compact" in el.dataset)) el.title = kind === "relative" ? f.exact(v, "date") : f.exact(v, kind === "money" ? "money" : "number");
  }
}
