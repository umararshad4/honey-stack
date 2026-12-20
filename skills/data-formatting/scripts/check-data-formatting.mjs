#!/usr/bin/env node
// check-data-formatting.mjs — find the data that is formatted by hand and reads wrong somewhere:
// plurals glued together from strings ("1 items", "0 item", English-only "s"), money with toFixed
// and a hard-coded "$" (no grouping, wrong decimals for JPY, the symbol on the wrong side in
// German), percents multiplied and suffixed by hand, dates and times assembled from getMonth() and
// month-name arrays, toLocaleString() with no locale (the server's en-US on first paint, the
// device's after hydration), numbers left-aligned in table cells, byte sizes and durations divided
// out by hand with English labels, text cut with slice() + "...", and Intl formatters built again
// for every row.
//
// Zero dependencies. Heuristic, not a parser: treat the output as a first pass that a human
// (or Claude) confirms in context.
//
//   node check-data-formatting.mjs [dirs…] [--only rule,rule] [--json] [--check] [--all]
//
// --only    run some rules: plural, money, percent, dates, no-locale, numbers-left, units,
//           truncate, rebuilt
// --json    machine-readable output
// --check   exit 1 when there are ✗ findings (for CI / pre-commit)
// --all     list every ? finding instead of folding them per file

import fs from 'node:fs';
import path from 'node:path';

// ---------- args ----------
const argv = process.argv.slice(2);
const opt = { dirs: [], only: null, json: false, check: false, all: false };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--only') opt.only = new Set(argv[++i].split(',').map(s => s.trim()));
  else if (a === '--json') opt.json = true;
  else if (a === '--check') opt.check = true;
  else if (a === '--all') opt.all = true;
  else opt.dirs.push(a);
}
if (!opt.dirs.length) opt.dirs.push('.');
const RULES = ['plural', 'money', 'percent', 'dates', 'no-locale', 'numbers-left', 'units', 'truncate', 'rebuilt'];
const on = r => !opt.only || opt.only.has(r);

// ---------- file walk ----------
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'out', 'coverage', 'vendor', '.svelte-kit',
  '.nuxt', '.turbo', '.cache', '.output', '.vercel', '__snapshots__', '__tests__', '__mocks__', 'storybook-static', 'fixtures',
  'locale', 'locales', 'i18n', 'translations', 'messages', 'lang', 'e2e', 'cypress', 'playwright', 'test', 'tests', 'scripts', 'migrations', 'seed', 'seeds', 'testing', 'mocks', '__stories__', 'stories', 'demo', 'demos', 'examples']);
const CODE = new Set(['.html', '.htm', '.jsx', '.tsx', '.js', '.ts', '.mjs', '.cjs', '.vue', '.svelte', '.astro']);
const MARKUP = new Set(['.html', '.htm', '.jsx', '.tsx', '.vue', '.svelte', '.astro']);
const files = [], pkgs = [];
function walk(p, top) {
  let st; try { st = fs.statSync(p); } catch { return; }
  if (st.isDirectory()) {
    const b = path.basename(p);
    if (!top && (SKIP_DIRS.has(b) || b.startsWith('.'))) return;
    for (const f of fs.readdirSync(p)) walk(path.join(p, f));
    return;
  }
  const ext = path.extname(p).toLowerCase(), base = path.basename(p);
  if (base === 'package.json') { try { pkgs.push({ dir: path.dirname(p), json: JSON.parse(fs.readFileSync(p, 'utf8')) }); } catch {} return; }
  if (!CODE.has(ext)) return;
  if (/\.min\.|\.d\.ts$|\.test\.|[.-]spec\.|\.e2e\.|\.mock\.|\.stories\.|\.config\.|^data-formatting\.(js|css)$|^check-data-formatting\.mjs$/.test(base)) return;
  const src = fs.readFileSync(p, 'utf8');
  if (src.length > 600_000 || src.split('\n', 5).some(l => l.length > 3000)) return;   // bundles, minified
  files.push({ file: p, ext, src, markup: MARKUP.has(ext) || (/<[A-Za-z][\w.]*[\s>]/.test(src) && /return\s*\(|=>\s*\(|html`/.test(src)) });
}
opt.dirs.forEach(d => walk(d, true));

// ---------- helpers ----------
function lines(f) { if (!f.nl) { f.nl = [0]; for (let i = 0; i < f.src.length; i++) if (f.src.charCodeAt(i) === 10) f.nl.push(i + 1); } return f.nl; }
function lineAt(f, i) { const nl = lines(f); let lo = 0, hi = nl.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; nl[m] <= i ? lo = m : hi = m - 1; } return lo + 1; }
const clip = s => { s = s.replace(/\s+/g, ' ').trim(); return s.length > 72 ? s.slice(0, 69) + '…' : s; };
/* comments blanked to spaces, so code patterns don't match prose (positions kept) */
function code(f) {
  if (f.code) return f.code;
  let out = '', i = 0; const s = f.src, js = !['.html', '.htm'].includes(f.ext);
  while (i < s.length) {
    const c = s[i];
    if (js && c === '/' && s[i + 1] === '/' && s[i - 1] !== ':' && s[i - 1] !== '\\') { const j = s.indexOf('\n', i); const e = j < 0 ? s.length : j; out += ' '.repeat(e - i); i = e; continue; }
    if (js && c === '/' && s[i + 1] === '*') { const j = s.indexOf('*/', i + 2); const e = j < 0 ? s.length : j + 2; out += s.slice(i, e).replace(/[^\n]/g, ' '); i = e; continue; }
    if (s.startsWith('<!--', i)) { const j = s.indexOf('-->', i); const e = j < 0 ? s.length : j + 3; out += s.slice(i, e).replace(/[^\n]/g, ' '); i = e; continue; }
    out += c; i++;
  }
  return f.code = out;
}
/* an opening tag from "<" at i: its attributes (quotes and {…} skipped) and the index after ">" */
function tagAt(src, i) {
  let k = i + 1, depth = 0;
  for (; k < src.length; k++) {
    const c = src[k];
    if (c === '"' || c === "'") { if (depth) continue; const j = src.indexOf(c, k + 1); if (j < 0) break; k = j; continue; }
    if (c === '{') depth++; else if (c === '}') depth--;
    else if (c === '>' && depth <= 0) break;
  }
  const raw = src.slice(i, k + 1), name = raw.match(/^<([\w.:-]+)/)?.[1] ?? '';
  return { name, attrs: raw.slice(name.length + 1, -1), end: k + 1, self: /\/\s*>$/.test(raw) };
}
function inner(src, t, cap = 1200) {
  if (t.self) return '';
  const re = new RegExp(`<(/?)${t.name.replace(/[.$]/g, '\\$&')}\\b[^>]*?(/?)>`, 'g'); re.lastIndex = t.end; let depth = 1, m;
  while ((m = re.exec(src)) && m.index - t.end < cap) { if (m[1]) { if (--depth === 0) return src.slice(t.end, m.index); } else if (!m[2]) depth++; }
  return src.slice(t.end, t.end + Math.min(cap, 400));
}

const found = [];
const rel = f => path.relative(process.cwd(), f.file) || f.file;
const add = (rule, f, index, sure, snippet, msg) => {
  if (!on(rule)) return;
  const line = index == null ? 0 : lineAt(f, index);
  if (found.some(x => x.rule === rule && x.file === rel(f) && x.line === line)) return;
  found.push({ rule, file: rel(f), line, sure, snippet: clip(snippet), msg });
};

/* project facts, per package: SSR frameworks render the first paint on a server whose locale is not the user's;
   an i18n library means English-only plurals and labels bypass it */
const pkgFor = f => pkgs.filter(p => f.file.startsWith(p.dir + path.sep)).sort((a, b) => b.dir.length - a.dir.length)[0]?.json;
const deps = j => ({ ...j?.dependencies, ...j?.devDependencies, ...j?.peerDependencies });
const SSR = /^(next|nuxt|@sveltejs\/kit|astro|@remix-run\/\w+|remix|gatsby|@angular\/ssr|@builder\.io\/qwik-city|solid-start|@solidjs\/start|@tanstack\/(react-)?start|vike)$/;
const I18N = /^(i18next|react-i18next|next-i18next|react-intl|next-intl|vue-i18n|@lingui\/\w+|svelte-i18n|@formatjs\/\w+|typesafe-i18n|rosetta|@inlang\/paraglide-js|@nuxtjs\/i18n|i18n-js|@tolgee\/\w+|use-intl)$/;
const ssr = f => Object.keys(deps(pkgFor(f))).some(d => SSR.test(d)) && !/^\s*["']use client["']/.test(f.src) || /\.server\.|\/server\/|getServerSideProps|getStaticProps|loader\s*=|export\s+(async\s+)?function\s+(loader|load|GET)\b/.test(f.file + f.src);
const i18n = f => Object.keys(deps(pkgFor(f))).some(d => I18N.test(d)) || /\b(useTranslation|useIntl|useTranslations|\$t\(|i18n\.t\(|t\(\s*["'][\w.:-]+["']\s*,\s*\{\s*count)/.test(f.src);
const usesRuntime = files.some(f => /data-formatting(\.js)?["']/.test(f.src));

const COUNT = String.raw`(?:[\w$.?!]*\.(?:length|size|count|total)|(?:[a-z][\w$]*?)?(?:Count|Total|Length|Qty|Quantity)|(?:count|total|cnt|qty|quantity|num|n)|(?:num|number)(?:Of)?[A-Z]\w*)(?![\w$])`;
const NOUN = String.raw`(?:[a-z][a-z-]{1,20}(?:s|es|ies))`;
const NOT_NOUN = /^(is|was|has|does|this|its|yes|less|plus|minus|ms|days?|hours?|mins?|secs?|px|rems?|ems?|vs|us|as|bus|alias|status|access|address|process|class|canvas|focus|bonus|progress|success|always|across|series|species|news|lens|ss)$/;
const lineOf = (s, i) => s.slice(s.lastIndexOf('\n', i) + 1, s.indexOf('\n', i) < 0 ? s.length : s.indexOf('\n', i));
const LOGGY = /\b(console|logger|log|logs|this\.log)\s*\.\s*\w+\(|\blog\(|\b(debug|trace|info|warn|error)\(|\bthrow\b|new\s+\w*(Error|Exception)\(|\bspinner\.|\bassert/;
const UI_COPY = /toast|notify|message\s*:|title\s*:|description\s*:|label\s*:|text\s*:|placeholder|aria-label|\bt`|\bt\(/;
const singular = w => w.replace(/ies$/, 'y').replace(/(ch|sh|ss|x|z)es$/, '$1').replace(/s$/, '');
const MONEY_WORD = /\b(price|amount|total|subtotal|cost|balance|revenue|spend|budget|fee|fees|tax|payout|charge|salary|mrr|arr|invoice|refund|discount|currency|usd|eur|gbp|dollars?|cents|credit|credits)|Price|Cost|Amount|Total|Fee|Subtotal|Balance|Revenue/;
const MONEY = /\b(price|amount|total|subtotal|cost|balance|revenue|spend|budget|fee|fees|tax|payout|charge|salary|mrr|arr|invoice|refund|discount|tip|currency|usd|eur|gbp|dollars?|cents)\b|(?<![\w$])\$(?![\w{])|[€£¥]/i;

// 1. plural: "1 items", "0 item", and English-only "s" suffixes
if (on('plural')) for (const f of files) {
  const s = code(f), loc = i18n(f);
  /* `${count} items` · count + " items" · {items.length} results (JSX) */
  const pats = [
    new RegExp(String.raw`\$\{\s*(${COUNT})\s*\}\s+(${NOUN})\b`, 'g'),
    new RegExp(String.raw`\b(${COUNT})\s*\+\s*["'\x60]\s+(${NOUN})\b`, 'g'),
    ...(f.markup ? [new RegExp(String.raw`(?<![$\w])\{\{?\s*(${COUNT})\s*\}\}?\s+(${NOUN})\b(?![^<{]*\})`, 'g')] : []),
  ];
  for (const re of pats) for (const m of s.matchAll(re)) {
    const word = m[2].toLowerCase(); if (NOT_NOUN.test(word)) continue;
    if (LOGGY.test(lineOf(s, m.index))) continue;                          // logs and errors are for developers
    const around = s.slice(Math.max(0, m.index - 160), m.index + m[0].length + 60);
    if (new RegExp(String.raw`===?\s*1\s*\?|!==?\s*1\s*\?|>\s*1\s*\?|plural|Plural|pluralize|select\(`).test(around)) continue;
    add('plural', f, m.index, f.markup || UI_COPY.test(lineOf(s, m.index)), m[0], `"${m[2]}" is glued after the number, so a count of 1 reads "1 ${word}", and no other language can change the word or its order. Pick the form with Intl.PluralRules (the runtime's f.plural(n, { one: "# ${singular(word)}", other: "# ${word}" })) or your i18n library's count plurals.`);
  }
  /* count === 1 ? "item" : "items" · (n !== 1 ? "s" : "") · n > 1 ? "s" */
  for (const m of s.matchAll(/([\w$.\]\)]+)\s*(>\s*1|>=\s*2|!==?\s*1|===?\s*1|<=\s*1|<\s*2)\s*\?\s*(["'`])([^"'`\n]{0,24})\3\s*:\s*(["'`])([^"'`\n]{0,24})\5/g)) {
    const a = m[4], b = m[6], plural = /^(s|es)$/.test(a) || /^(s|es)$/.test(b) || (a && b && (a + 's' === b || b + 's' === a || a.replace(/y$/, 'ies') === b || b.replace(/y$/, 'ies') === a));
    if (!plural) continue;
    const zeroWrong = /^(>\s*1|>=\s*2)$/.test(m[2].replace(/\s+/g, ' ').replace(/ /g, '')) || /^(<=\s*1|<\s*2)$/.test(m[2]);
    add('plural', f, m.index, zeroWrong || loc, m[0], zeroWrong
      ? `this treats 0 as singular, so it says "0 file" where English says "0 files". Use Intl.PluralRules (f.plural) or test === 1, and give 0 its own message ("No files").`
      : loc ? 'an English-only plural in a project with an i18n library: French uses the singular for 0 and 1, Russian and Polish have three forms, Arabic six. Use the library\'s count plurals (t("files", { count })) or Intl.PluralRules.'
        : 'an English-only plural. Right in English today; the day this ships in another language, French needs the singular for 0, Polish three forms, Arabic six. Intl.PluralRules (f.plural) costs nothing now.');
  }
}

// 2. money: toFixed(2) on amounts, symbols glued on by hand
if (on('money')) for (const f of files) {
  const s = code(f);
  for (const m of s.matchAll(/\.toFixed\(\s*(\d)\s*\)/g)) {
    const line = s.slice(s.lastIndexOf('\n', m.index) + 1, s.indexOf('\n', m.index) < 0 ? s.length : s.indexOf('\n', m.index));
    const before = s.slice(Math.max(0, m.index - 80), m.index);
    if (!MONEY.test(line) || LOGGY.test(line) || /percent|ratio|\*\s*100|%/.test(line) && !/[€£¥]|(?<![\w$])\$(?![\w{])/.test(line)) continue;
    if (/Number\(|parseFloat\(|\+\s*$|Math\.round\(/.test(before.slice(-20)) && !/[$€£¥]|`|["']/.test(line.replace(/\.toFixed\(\d\)/, ''))) continue;   // rounding for maths, not shown
    add('money', f, m.index, true, line.trim(), `money printed with toFixed(${m[1]}): no thousands separators ("1234567.89"), the decimal point is a comma in most of Europe, the symbol's side and spacing change by locale ("1.234,57 €"), and the decimals belong to the currency (JPY has 0, KWD 3). Format with Intl.NumberFormat({ style: "currency", currency }) (f.money(v, "USD")).`);
  }
  const GLUED = 'a currency symbol glued on by hand: "$" is US, Canadian, Australian and Mexican dollars at once, German puts the symbol after the number with a space ("1.234,50 $"), and the number beside it has no locale grouping. Let the formatter place it: f.money(amount, currency).';
  /* "$" + amount · `$${amount}` · `€${amount}` · amount + " €" */
  for (const m of s.matchAll(/(["'`])[$€£¥]\1\s*\+\s*[\w$(]|(?<![\\$])[$€£¥]\$\{\s*[^}]{1,60}\}|[\w$)\]]\s*\+\s*(["'`])\s?[€£¥]\2/g)) {
    if (/^\$\$\{/.test(m[0]) && !MONEY.test(m[0].slice(1).replace(/\$\{/, '')) && !MONEY_WORD.test(lineOf(s, m.index))) continue;   // `$${varName}`: a GraphQL or shell variable
    if (LOGGY.test(lineOf(s, m.index))) continue;
    add('money', f, m.index, true, m[0], GLUED);
  }
  /* JSX text: >${price}< reads as a literal "$" before {price} */
  if (['.jsx', '.tsx'].includes(f.ext)) for (const m of s.matchAll(/>\s*[$€£¥]\{\s*[\w$.?()]*?(price|amount|total|subtotal|cost|balance|revenue|fee|tax|spend|budget|mrr|arr)\w*[^}]{0,30}\}/gi))
    add('money', f, m.index, false, m[0], GLUED);
}

// 3. percent: multiplied and suffixed by hand
if (on('percent')) for (const f of files) {
  const s = code(f);
  for (const m of s.matchAll(/\*\s*100\s*\)?\s*(?:\.toFixed\(\s*\d\s*\)|\))?[^;\n]{0,24}?(?:\+\s*["'`]\s*%|\}\s*%)|Math\.round\([^)]{1,60}\*\s*100\s*\)\s*(?:\+\s*["'`]\s*%|\}\s*%)/g)) {
    { const before = s.slice(Math.max(0, m.index - 90), m.index);
      if (/(width|height|left|right|top|bottom|inset|offset|translate[XY]?|transform|basis|flexBasis|margin|padding|style|x|y|cx|cy|x1|x2|y1|y2|r|radius|position|stop|gradient|clip|mask|size)\s*[:=(]\s*[^;,\n]*$/i.test(before) || /\$\{[^}]*$/.test(before) && /(width|height|left|top|translate|calc)\s*[:(]/i.test(before)) continue; }   // CSS geometry, not text
    add('percent', f, m.index, true, m[0], 'a percent built by hand (× 100, toFixed, "%"): no locale spacing ("12,3 %" in German and French, "%12" in Turkish), no sign for changes, and -0% when a small drop rounds to zero. Pass the ratio to Intl.NumberFormat({ style: "percent" }) (f.percent(0.123), f.delta(-0.031) for changes).');
  }
}

// 4. dates: built from parts, month and weekday names in arrays
if (on('dates')) for (const f of files) {
  const s = code(f);
  for (const m of s.matchAll(/\[\s*(["'`])(Jan|January)\1\s*,\s*(["'`])(Feb|February)\3|\[\s*(["'`])(Sun|Sunday|Mon|Monday)\5\s*,\s*(["'`])(Mon|Monday|Tue|Tuesday)\7/g))
    add('dates', f, m.index, f.markup && !/enum|z\.|IsIn|Validator|ApiProperty|values\s*:|as const/.test(s.slice(Math.max(0, m.index - 120), m.index + 200)), m[0], 'month or weekday names in an array: English only, and it hard-codes the order around them. Intl.DateTimeFormat gives every locale its own names and order ({ month: "short" } → "Dec", "Dez.", "12月", "ديسمبر").');
  for (const m of s.matchAll(/get(?:UTC)?Hours\(\)[^;\n]{0,40}?["'`]\s*:\s*["'`]?[^;\n]{0,40}?get(?:UTC)?Minutes\(\)|get(?:UTC)?(?:Date|Month|FullYear)\(\)[^;\n]{0,30}?\.padStart\(\s*2|padStart\(\s*2[^;\n]{0,40}get(?:UTC)?(?:Date|Month|Hours|Minutes)\(\)/g))
    add('dates', f, m.index, f.markup || UI_COPY.test(lineOf(s, m.index)), m[0], 'a date or time assembled from getHours()/getMonth() and padStart: always 24-hour or always one order, in the device\'s zone, and in Latin digits. Format it with Intl.DateTimeFormat (f.date(d, "time"), f.date(d)); date-craft covers zones and parsing.');
  for (const m of s.matchAll(/\$\{\s*[\w$.]*getMonth\(\)\s*\+\s*1\s*\}|getMonth\(\)\s*\+\s*1\s*\)?\s*\+\s*["'`][/.-]/g))
    add('dates', f, m.index, f.markup || UI_COPY.test(lineOf(s, m.index)), m[0], 'a numeric date assembled from getMonth() + 1: 12/20 or 20/12 depending on who reads it, and the device\'s zone. Format with Intl.DateTimeFormat (f.date(d) → "Dec 20", "20. Dez.", "12月20日"); date-craft\'s checker goes further into ambiguous and UTC dates.');
  for (const m of s.matchAll(/\.toISOString\(\)\s*(?:\.slice\(\s*0\s*,\s*(10|16|19)\s*\)|\.split\(\s*["']T["']\s*\)\s*\[\s*0\s*\]|\.substring\(\s*0\s*,\s*(10|16)\s*\))/g)) {
    const around = s.slice(Math.max(0, m.index - 200), m.index + 120);
    const shown = f.markup && /[{>]|innerText|textContent|label|title|placeholder/.test(around) && !/fetch|params|query|key|api|url|href|value\s*=|\bvalue\b|filename|download|\.csv|json|body|where|gte|lte/i.test(around);
    add('dates', f, m.index, shown, m[0], `an ISO string cut to ${m[1] === '16' || m[2] === '16' ? 'a date and time' : 'a date'} — ${shown ? 'and shown to people: ' : ''}2026-12-20 is fine for machines, wrong as UI (people read "Dec 20"), and it is the UTC day, a day off for half the world in the evening. Shown dates go through Intl.DateTimeFormat (f.date(d)); keep the ISO form for APIs, file names and <time datetime>.`);
  }
}

// 5. no-locale: toLocaleString() and Intl constructors with no locale
if (on('no-locale')) for (const f of files) {
  const s = code(f), server = ssr(f);
  for (const m of s.matchAll(/\.toLocale(String|DateString|TimeString)\(\s*(\)|undefined\s*[,)]|\[\]\s*[,)])|new\s+Intl\.(NumberFormat|DateTimeFormat|RelativeTimeFormat|ListFormat|PluralRules)\(\s*(\)|undefined\s*[,)]|\{)/g)) {
    const what = m[1] ? `toLocale${m[1]}()` : `new Intl.${m[3]}()`;
    if (m[3] && m[4] === '{') { /* options but no locale: same problem */ }
    add('no-locale', f, m.index, server, m[0], `${what} with no locale uses whatever the runtime has: ${server ? 'here that is the server (en-US on most hosts) for the first paint and the browser after hydration, so the text flips and React warns of a mismatch' : 'the browser\'s language, not the language your UI is in, so a German UI on an English Chrome shows "1,234.5" next to German words'}. Pass the app's locale (the same value on the server and the client): formatter({ locale }) or .toLocaleString(locale, options).`);
  }
}

// 6. numbers-left: number cells that aren't aligned to the end in tabular figures
if (on('numbers-left')) for (const f of files.filter(f => f.markup)) {
  const s = code(f);
  if (!/<(td|Td|TableCell|DataTableCell|v-data-table|el-table-column|th)\b/.test(s)) continue;
  const alignedFile = /tabular-nums|font-variant-numeric|text-right|text-end|align\s*=\s*["']?(right|end)|textAlign\s*:\s*["'](right|end)|justify-end|numeric\b|align:\s*["'](right|end)/;
  const NUMBERY = /toLocaleString|toFixed|format(?:Number|Currency|Money|Price|Bytes|Size|Percent|Amount)?\(|\b(price|amount|total|subtotal|cost|balance|revenue|count|qty|quantity|size|bytes|percent|score|votes|views|downloads|stars|units|seats|mrr|arr)\b/i;
  for (const m of s.matchAll(/<(td|Td|TableCell|DataTableCell)\b/g)) {
    const t = tagAt(s, m.index), body = inner(s, t, 400);
    if (!NUMBERY.test(body) || /<[A-Za-z]/.test(body) || /href|onClick|\bname\b|title|email|status|label/i.test(body) || /[a-z]At\b|Date\b|\bdate|\btime/.test(body)) continue;
    if (!/\{[^}]*\}|\$\{|\{\{/.test(body)) continue;                       // a literal header-ish cell
    if (alignedFile.test(t.attrs) || /text-(right|end)|tabular|num/.test(body.slice(0, 120))) continue;
    add('numbers-left', f, m.index, !alignedFile.test(s), `<${t.name}${t.attrs.trim() ? ' ' + clip(t.attrs).slice(0, 36) : ''}>${clip(body).slice(0, 40)}`, 'a number cell with no end alignment or tabular figures: digits of different widths, left-aligned, so 1,204 and 98 don\'t line up and nobody can compare a column at a glance. Right-align numbers (text-align: end, so RTL flips it), use font-variant-numeric: tabular-nums, the header aligned the same way, and one number of decimals per column (f.column).');
  }
}

// 7. units: bytes and durations divided out by hand
if (on('units')) for (const f of files) {
  const s = code(f);
  for (const m of s.matchAll(/\/\s*(1024|1000|1e3|1e6|1048576|1073741824|\(\s*1024\s*\*\s*1024\s*\))\b[^;\n]{0,80}?(?:["'`]|\}\}?)\s*(KB|MB|GB|TB|kB|KiB|MiB|GiB|bytes?)\b|["'`](KB|MB|GB|TB)["'`]\s*,\s*["'`](MB|GB|TB|PB)["'`]/g)) {
    const binaryWithDecimal = /1024|1048576|1073741824/.test(m[0]) && /\b(KB|MB|GB|TB|kB)\b/.test(m[0]);
    add('units', f, m.index, true, m[0], `byte sizes worked out by hand${binaryWithDecimal ? ' (divided by 1024 but labelled MB: macOS, iOS and every drive maker say 1 MB = 1,000,000 bytes, so your 4.2 MB file shows as 4.0)' : ''}: English unit labels, Latin digits and a fixed decimal point. f.bytes(n) picks the unit, rounds to 3 significant digits and lets the locale write it ("4,4 MB", "٤٫٤ م.ب"); binary: true for KiB when you mean it.`);
  }
  for (const m of s.matchAll(/Math\.floor\([^)]{1,40}\/\s*(60|3600|86400|60000|3600000)\s*\)[^;\n]{0,60}?["'`]\s*(h|hr|hrs|hours?|m|min|mins|minutes?|s|sec|secs|seconds?|d|days?)\b/g))
    add('units', f, m.index, false, m[0], 'a duration split by hand with English unit letters: "1h 24m" is "1 Std., 24 Min." in German and "1時間24分" in Japanese. Intl.DurationFormat (or f.duration(seconds)) writes it per locale, with the two largest units.');
}

// 8. truncate: text cut by characters with "..."
if (on('truncate')) for (const f of files) {
  const s = code(f);
  for (const m of s.matchAll(/\.(slice|substring|substr)\(\s*0\s*,\s*([\w$.]+|\d+)\s*\)\s*(\+\s*["'`](\.\.\.|…)["'`]|\}\s*(\.\.\.|…))/g)) {
    const around = s.slice(Math.max(0, m.index - 120), m.index);
    const fileish = /file|name|path|url|filename|attachment|\bid\b|hash|sha|address|wallet|key|token/i.test(around);
    if (LOGGY.test(lineOf(s, m.index))) continue;
    const mask = /^\d$/.test(m[2]) && +m[2] < 8;                           // "sk_l..." a masked secret, not truncation
    add('truncate', f, m.index, !mask && (f.markup || UI_COPY.test(lineOf(s, m.index))), m[0], `text cut at a character count with "${m[4] ?? m[5]}": it can split an emoji or an accent in half, it ignores how wide the letters are (20 "W"s vs 20 "i"s), and ${fileish ? 'for file names and IDs it throws away the end people need (".pdf", the last four characters).' : 'the full text is gone for screen readers and copy.'} End-truncate prose with CSS (overflow: hidden; text-overflow: ellipsis; white-space: nowrap); cut file names and IDs in the middle with fit(el) or truncateMiddle(), keeping the extension.`);
  }
}

// 9. rebuilt: Intl formatters constructed per row or per render
if (on('rebuilt')) for (const f of files) {
  const s = code(f);
  for (const m of s.matchAll(/\.(map|forEach|flatMap|reduce)\(\s*(?:\([^)]*\)|[\w$]+)\s*=>[\s\S]{0,500}?(new\s+Intl\.(NumberFormat|DateTimeFormat|RelativeTimeFormat|PluralRules|ListFormat|Collator)\(|\.toLocale(?:String|DateString|TimeString)\(\s*[^)\s][^)]*\{)/g)) {
    add('rebuilt', f, m.index + m[0].indexOf(m[2]), false, m[2], `a new Intl formatter for every item: building one costs 20–100× a format() call (toLocaleString with options builds one each time), which shows in tables of a few hundred rows and in charts. Create it once outside the loop, memoize it per locale (useMemo, a module-level cache), or use the runtime's formatter(), which caches by locale and options.`);
  }
}

// ---------- report ----------
const sure = found.filter(x => x.sure).length, unsure = found.filter(x => !x.sure).length;
const anySsr = files.some(f => ssr(f)), anyI18n = files.some(f => i18n(f)), intlUsed = files.some(f => /Intl\.(NumberFormat|DateTimeFormat|PluralRules)/.test(f.src));
if (opt.json) {
  console.log(JSON.stringify({ files: files.length, intl: intlUsed, i18n: anyI18n, ssr: anySsr, runtime: usesRuntime, findings: found }, null, 2));
} else {
  console.log(`Scanned ${files.length} files.  Intl formatters used: ${intlUsed ? 'yes' : 'no'} · i18n library: ${anyI18n ? 'yes' : 'no'} · server rendering: ${anySsr ? 'yes' : 'no'}${usesRuntime ? ' · data-formatting runtime: yes' : ''}\n`);
  for (const r of RULES) {
    const list = found.filter(x => x.rule === r).sort((a, b) => b.sure - a.sure || a.file.localeCompare(b.file) || a.line - b.line);
    if (!list.length) continue;
    console.log(`■ ${r}  ${list.filter(x => x.sure).length} ✗ · ${list.filter(x => !x.sure).length} ?`);
    const folded = new Map();
    for (const x of list) {
      const same = list.filter(y => y.sure === x.sure && y.file === x.file && y.msg === x.msg);
      if (!opt.all && !x.sure && same.length > 3) {
        if (folded.has(x.file + x.msg)) continue; folded.set(x.file + x.msg, 1);
        console.log(`    ? ${x.file}  ${same.length}× lines ${same.slice(0, 8).map(y => y.line).join(', ')}${same.length > 8 ? '…' : ''}`);
        console.log(`      ${x.msg}`); continue;
      }
      console.log(`    ${x.sure ? '✗' : '?'} ${x.file}${x.line ? ':' + x.line : ''}  ${x.snippet}`);
      console.log(`      ${x.msg}`);
    }
    console.log('');
  }
  console.log(`${sure} problem${sure === 1 ? '' : 's'} (✗)${unsure ? `, ${unsure} to check by eye (?)` : ''}.`);
  console.log('Heuristic: read each one in context before changing it.');
}
if (opt.check && sure) process.exit(1);
