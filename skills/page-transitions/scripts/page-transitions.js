// page-transitions.js — route changes that move like one product: the View Transitions API with a
// direction (forward slides in from the right, Back reverses it, tabs move by their index), chrome
// that never moves (header, sidebar and tab bar stay live while the page changes under them), shared
// elements named one item at a time (the row's avatar and title travel to the detail page and back),
// a 100 ms budget after which the slide is skipped and the new page just fades in, interruptions that
// skip cleanly, scroll restored before the new page is captured, focus moved to the new h1, and
// reduced motion as a crossfade. Pair it with page-transitions.css. Zero dependencies.
//
//   import { go, route, track, crossDocument } from "./page-transitions.js";
//   go(() => render(page), { key: "mira" })               slide forward; the item's [data-pt-share] parts travel
//   go(() => render(list), { direction: "back" })          the same slide, reversed
//   go(() => show(tab), { kind: "tab", from: 0, to: 2 })   only the panel slides, left or right by index
//   go(() => render(sub), { kind: "push" })                a nested page covers the old one, which parallaxes under it
//   go(() => render(page), { load: () => api.get(id) })    load first; past 100 ms the slide is skipped
//   route()                                                plain History API router: links, Back, scroll, focus
//   track()                                                data-pt-dir for transitions your router starts itself
//   crossDocument()                                        the same for MPAs with @view-transition { navigation: auto }
//
// go() resolves with the ViewTransition (or a stand-in with the same promises when there is none):
// pause its animations (document.getAnimations()) and set currentTime to scrub. Without the API the
// new page slides in alone (Web Animations); under prefers-reduced-motion it crossfades, and nothing
// slides, travels or parallaxes.

export const EASE = "cubic-bezier(.2,0,0,1)", PUSH = "cubic-bezier(.32,.72,0,1)", IN = "cubic-bezier(.4,0,1,1)", OUT = "cubic-bezier(0,0,.2,1)";
export const T = { slide: 280, tab: 240, push: 300, fade: 150, late: 160, fallback: 200, budget: 100, mpaBudget: 1000 };
export const DISTANCE = { slide: 40, tab: 24, parallax: .25 };      // px at 1×; the parallax is a share of the page's width
const KINDS = ["slide", "tab", "push", "fade", "none"];

const html = () => document.documentElement;
const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const supported = () => typeof document !== "undefined" && typeof document.startViewTransition === "function";
const classes = () => typeof CSS !== "undefined" && CSS.supports?.("view-transition-class: a");
const $ = (sel, root = document) => typeof sel === "string" ? root.querySelector(sel) : typeof sel === "function" ? sel() : sel;
/* the page may be zoomed or scaled (a preview, a slide): view-transition pseudo-elements live in the root's
   unscaled space, so distances follow the page's own scale */
const scale = el => { const w = el?.offsetWidth; return w ? el.getBoundingClientRect().width / w : 1; };
const settled = () => Promise.resolve();

export const config = {
  page: "[data-pt-page], main",         // what changes; the root when there is none
  panel: "[data-pt-panel], [role=tabpanel]",
  chrome: "[data-pt-chrome]",           // header, sidebar, tab bar: never animated
  scroller: null,                       // the element that scrolls the page (null: the window)
  budget: T.budget, late: "fade",       // a page slower than budget: "fade" in (160 ms) or "none"
  reduce: "fade",                       // under reduced motion: "fade" or "none"
  focus: true, scroll: true,
};
export function setup(o = {}) { Object.assign(config, o); return config; }

/* ---------- history: which way is this navigation going ---------- */
let idx = 0, lastDir = "forward";
const entryKey = () => (typeof navigation !== "undefined" && navigation.currentEntry?.key) || history.state?.key || history.state?.__ptk || location.href;
const entryIndex = () => (typeof navigation !== "undefined" && navigation.currentEntry ? navigation.currentEntry.index : history.state?.idx ?? history.state?.__pt ?? idx);
const depth = url => new URL(url, location.href).pathname.split("/").filter(Boolean).length;
/* a link up the hierarchy (breadcrumb, close, "All people") slides back although it adds a history entry */
export const hierarchy = (to, from = location.href) => depth(to) < depth(from) ? "back" : "forward";
export const byIndex = (from, to) => to < from ? "back" : "forward";

let tracking;
/* sets html[data-pt-dir] before every navigation, from the Navigation API (any router) or history.state,
   so transitions a router starts itself (React Router's viewTransition, SvelteKit, Astro) know their way */
export function track() {
  if (tracking || typeof window === "undefined") return tracking;
  const set = d => { lastDir = d; html().dataset.ptDir = d; };
  if (typeof navigation !== "undefined" && navigation.addEventListener) {
    const onNav = e => {
      const from = navigation.currentEntry?.index ?? 0;
      if (e.navigationType === "traverse") set(e.destination.index < from ? "back" : "forward");
      else if (e.navigationType === "push") set(hierarchy(e.destination.url));
      else set("none");
    };
    navigation.addEventListener("navigate", onNav);
    tracking = { destroy: () => { navigation.removeEventListener("navigate", onNav); tracking = null; } };
  } else {
    if (history.state?.__pt == null) history.replaceState({ ...history.state, __pt: idx = 0, __ptk: Math.random().toString(36).slice(2) }, "");
    const onPop = e => { const i = e.state?.idx ?? e.state?.__pt ?? 0; set(i < idx ? "back" : "forward"); idx = i; };
    addEventListener("popstate", onPop, true);
    tracking = { destroy: () => { removeEventListener("popstate", onPop, true); tracking = null; } };
  }
  return tracking;
}

/* ---------- scroll: saved per history entry, restored before the new page is captured ---------- */
/* Positions are saved while the user scrolls, under the entry that is on screen (not the URL's entry:
   on Back the URL has already changed when popstate fires, and saving then would overwrite the list's
   position with the detail page's). */
const positions = new Map();
let shown = null, listening = null;
const scrollerOf = () => $(config.scroller);
const readScroll = () => { const s = scrollerOf(); return s ? s.scrollTop : scrollY; };
const writeScroll = y => { const s = scrollerOf(); if (s) s.scrollTop = y; else scrollTo({ top: y, behavior: "instant" }); };
const persist = () => { try { sessionStorage.setItem("pt:scroll", JSON.stringify([...positions].slice(-50))); } catch {} };
function listen() {
  const target = scrollerOf() ?? window;
  shown ??= entryKey();
  if (listening === target) return;
  listening?.removeEventListener("scroll", onScroll);
  (listening = target).addEventListener("scroll", onScroll, { passive: true });
  if (!positions.size) try { for (const [k, v] of JSON.parse(sessionStorage.getItem("pt:scroll")) ?? []) positions.set(k, v); } catch {}
}
let queued = false;
function onScroll() { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; remember(); }); }
/* save the position of the page on screen now (go() does it before every navigation) */
export function remember() { listen(); positions.set(shown, readScroll()); persist(); }
/* after the new page renders: it is now the one on screen; Back gets its saved position, anything else the top */
export function restore(key = entryKey()) { listen(); shown = key; writeScroll(positions.get(key) ?? 0); }
const arrived = (y = 0) => { listen(); shown = entryKey(); writeScroll(y); };

/* ---------- names: only what this navigation needs, only while it runs ---------- */
const named = new Set();
function name(el, value, cls) {
  if (!el) return;
  el.style.viewTransitionName = value;
  if (cls && classes()) el.style.viewTransitionClass = cls;
  named.add(el);
}
function unname(el) { if (!el) return; el.style.viewTransitionName = ""; el.style.viewTransitionClass = ""; named.delete(el); }
const clearNames = () => [...named].forEach(unname);

const pageOf = (kind, o) => {
  const page = $(o.page ?? config.page);
  return kind === "tab" ? $(o.panel ?? config.panel, page ?? document) ?? page : page;
};
/* the shared parts of one item: [data-pt-share] inside [data-pt-key="…"] (or on it), names pt-share-<part>.
   Only the item being opened is named, so a list of fifty avatars never has two with one name. */
function shares(key, root) {
  if (key == null || !root) return [];
  const esc = CSS.escape(String(key)), out = [];
  const owners = [...root.querySelectorAll(`[data-pt-key="${esc}"]`)];
  if (root.matches?.(`[data-pt-key="${esc}"]`)) owners.unshift(root);
  for (const owner of owners) for (const el of [owner, ...owner.querySelectorAll("[data-pt-share]")])
    if (el.dataset.ptShare && !out.some(x => x.dataset.ptShare === el.dataset.ptShare)) out.push(el);
  return out;
}
function nameAll(kind, page, key) {
  if (page) name(page, "pt-page");
  else html().dataset.ptRoot = "";
  /* chrome outside the page always stays; chrome inside it (a section's tab bar) stays only between its own tabs */
  document.querySelectorAll(config.chrome).forEach((el, i) => {
    if (page && page.contains(el) && kind !== "tab") return;
    if (page && el.contains(page)) return;
    name(el, "pt-chrome-" + (el.dataset.ptChrome || i), "pt-chrome");
  });
  if (kind !== "tab" && kind !== "fade") for (const el of shares(key, page ?? document.body)) name(el, "pt-share-" + el.dataset.ptShare, "pt-shared");
}

/* ---------- the transition ---------- */
let seq = 0, active = null;
/* skip the running transition (its DOM change still lands) and wait for its clean-up */
export async function skip() {
  const a = active; if (!a) return;
  a.vt.skipTransition();
  await a.vt.finished.catch(() => {});
}

function vars(kind, dir, page) {
  const k = scale(page ?? html()), D = T[kind] ?? T.slide, r = html().style;
  const w = (page ?? html()).getBoundingClientRect().width;
  r.setProperty("--pt-dur", D + "ms");
  r.setProperty("--pt-x", ((kind === "tab" ? DISTANCE.tab : DISTANCE.slide) * k).toFixed(2) + "px");
  r.setProperty("--pt-w", w.toFixed(2) + "px");
  r.setProperty("--pt-under", (w * DISTANCE.parallax).toFixed(2) + "px");
  /* the clip follows the page's corners, so a slide never shows a square corner over a rounded panel */
  const radius = page ? getComputedStyle(page).borderRadius.replace(/[\d.]+px/g, v => (parseFloat(v) * k).toFixed(2) + "px") : "0px";
  r.setProperty("--pt-radius", radius);
  html().dataset.ptKind = kind; html().dataset.ptDir = dir;
}
function unvars() {
  const r = html().style;
  ["--pt-dur", "--pt-x", "--pt-w", "--pt-under", "--pt-radius"].forEach(p => r.removeProperty(p));
  delete html().dataset.ptKind; delete html().dataset.ptRoot;
}

function after(kind, dir, o) {
  const page = $(o.page ?? config.page);
  const scroll = o.scroll ?? (config.scroll ? (dir === "back" ? "restore" : "top") : false);
  if (kind !== "tab") {
    if (scroll === "restore") restore(); else if (scroll === "top") arrived(0); else if (typeof scroll === "number") arrived(scroll); else { listen(); shown = entryKey(); }
  }
  if ((o.focus ?? config.focus) && kind !== "tab") focusNew(page, dir, o.key);
}
/* focus: Back returns to the item that was opened; everything else to the new page's heading */
export function focusNew(page = $(config.page), dir = "forward", key) {
  const root = page ?? document.body;
  let el = null;
  if (dir === "back" && key != null) {
    const item = root.querySelector(`[data-pt-key="${CSS.escape(String(key))}"]`);
    el = item?.matches("a[href],button,[tabindex]") ? item : item?.querySelector("a[href],button,[tabindex]");
  }
  el ??= root.querySelector("[data-pt-focus]") ?? root.querySelector("h1");
  if (!el) return null;
  if (!el.matches("a[href],button,input,select,textarea,[tabindex]")) el.setAttribute("tabindex", "-1");
  el.focus({ preventScroll: true });
  return el;
}

const fadeIn = page => (page ?? document.body).animate({ opacity: [0, 1] }, { duration: T.late, easing: OUT });
function fallback(kind, dir, page) {
  if (kind === "none" || kind === "fade" || reduced()) return kind === "fade" ? fadeIn(page) : null;
  const x = (kind === "tab" ? DISTANCE.tab : DISTANCE.slide) * (dir === "back" ? -1 : 1);
  return (page ?? document.body).animate({ translate: [`${x}px 0`, "0 0"], opacity: [0, 1] }, { duration: T.fallback, easing: EASE });
}
/* what go() returns when no View Transition ran: the same promises (ready rejects, as for a skipped one) */
const standIn = () => {
  const ready = Promise.reject(new DOMException("No view transition ran", "AbortError")); ready.catch(() => {});
  return { ready, updateCallbackDone: settled(), finished: settled(), types: new Set(), animation: null, skipTransition() { this.animation?.finish(); } };
};

/* go(update, opts): one navigation. update renders the new page (sync, or a promise that resolves once the
   DOM has the new page). opts:
     kind       "slide" (default) · "tab" · "push" · "fade" · "none"
     direction  "forward" | "back" (default: from from/to, else the last tracked navigation, else forward)
     from, to   tab indexes: the direction comes from their order
     key        the item being opened or returned to: its [data-pt-share] parts travel
     load       async work before anything moves (the old page stays live while it runs)
     budget     ms the page may take to be ready (100); past it the slide is skipped
     page, panel, scroll ("top" | "restore" | number | false), focus (true | false) */
export async function go(update, o = {}) {
  const token = ++seq, t0 = performance.now();
  let kind = o.kind ?? "slide";
  if (!KINDS.includes(kind)) throw new TypeError(`page-transitions: unknown kind "${kind}"`);
  const dir = o.direction ?? (o.from != null && o.to != null ? byIndex(o.from, o.to) : lastDir === "back" ? "back" : "forward");
  lastDir = "forward";
  if (reduced() && kind !== "none") kind = config.reduce;
  const budget = o.budget ?? config.budget;
  if (kind !== "tab") remember();

  let data;
  if (o.load) {
    data = await o.load();
    if (token !== seq) return null;                                  // a newer navigation won: this one never renders
  }
  const late = performance.now() - t0 > budget;
  const render = async () => { await update(data); if (token === seq) after(kind, dir, o); };

  if (late || kind === "none" || !supported()) {
    await skip();
    const updated = render(), shim = standIn(null);
    shim.updateCallbackDone = updated;
    shim.finished = updated.then(() => {
      const a = shim.animation = late ? (config.late === "fade" && kind !== "none" ? fadeIn(pageOf(kind, o)) : null) : supported() ? null : fallback(kind, dir, pageOf(kind, o));
      return a?.finished.then(() => {}, () => {});
    });
    shim.finished.catch(() => {});
    return shim;
  }

  await skip();                                                       // an interrupted transition lands at its end first
  if (token !== seq) return null;
  const page = pageOf(kind, o);
  vars(kind, dir, page);
  nameAll(kind, page, o.key);
  let updated = false, slow = false, timer = 0;
  const vt = document.startViewTransition(async () => {
    /* the clock starts when the old page is captured (the browser's next frame), not at the click */
    timer = setTimeout(() => { if (!updated) { slow = true; vt.skipTransition(); } }, budget);
    clearNames();                                                     // the old page's names are captured; free them
    await render();
    updated = true;
    if (slow) return;
    nameAll(kind, pageOf(kind, o), o.key);
  });
  /* the router loads inside update (no load option): past the budget the transition is skipped, so the old
     page stays live instead of frozen, and the new one fades in when it lands */
  vt.updateCallbackDone.then(() => { clearTimeout(timer); if (slow && config.late === "fade") fadeIn(pageOf(kind, o)); }, () => clearTimeout(timer));
  vt.ready.catch(() => {});
  const me = active = { vt, token };
  vt.finished.catch(() => {}).finally(() => { if (active === me) { active = null; clearNames(); unvars(); } });
  return vt;
}

/* ---------- a plain History API router, for sites without one ---------- */
const sameDoc = (a, e) => a && a.href && !a.target && !a.hasAttribute("download") && !a.hasAttribute("data-pt-skip") && e.button === 0
  && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.defaultPrevented && new URL(a.href).origin === location.origin
  && !(new URL(a.href).pathname === location.pathname && new URL(a.href).hash);

/* fetch the next document and swap the page element and the title */
export async function fetchPage(url) {
  const res = await fetch(url, { headers: { accept: "text/html" } });
  if (!res.ok) throw new Error(`page-transitions: ${res.status} for ${url}`);
  return new DOMParser().parseFromString(await res.text(), "text/html");
}
export function swapPage(doc) {
  const sel = typeof config.page === "string" ? config.page : "[data-pt-page], main";
  const next = doc.querySelector(sel), cur = document.querySelector(sel);
  if (!next || !cur) throw new Error("page-transitions: no page element to swap");
  cur.replaceChildren(...[...next.childNodes].map(n => document.importNode(n, true)));
  for (const a of next.getAttributeNames()) if (a !== "style") cur.setAttribute(a, next.getAttribute(a));
  document.title = doc.title;
}

/* route({ load, render, kind, direction }): intercepts same-origin link clicks, pushes history entries with an
   index, turns Back and Forward into reversed and forward transitions, restores scroll by entry */
export function route(o = {}) {
  const load = o.load ?? fetchPage, render = o.render ?? swapPage;
  const kindFor = o.kind ?? (() => "slide"), dirFor = o.direction ?? hierarchy;
  history.scrollRestoration = "manual";
  if (history.state?.__pt == null) history.replaceState({ ...history.state, __pt: 0, __ptk: Math.random().toString(36).slice(2) }, "");
  idx = history.state.__pt;
  let top = idx;
  let current = null;
  const nav = (url, { push = true, direction, key, kind } = {}) => {
    const from = location.href;
    return current = go(data => {
      if (push) { top = ++idx; history.pushState({ __pt: idx, __ptk: Math.random().toString(36).slice(2) }, "", url); }
      return render(data, url);
    }, { load: () => load(url), direction: direction ?? dirFor(url, from), key, kind: kind ?? kindFor(url, from) });
  };
  const onClick = e => {
    const a = e.target.closest?.("a[href]");
    if (!sameDoc(a, e) || !a.matches(o.links ?? "a[href]")) return;
    e.preventDefault();
    if (a.href === location.href || a.href === loading) return;      // a second click on the same link does nothing new
    loading = a.href;
    nav(a.href, { key: a.closest("[data-pt-key]")?.dataset.ptKey }).then(t => t?.updateCallbackDone)
      .catch(() => { location.href = a.href; }).finally(() => { if (loading === a.href) loading = null; });
  };
  let opened = null;                                                  // the key opened from this entry, for Back
  let loading = null;
  const onPop = e => {
    const i = e.state?.__pt ?? 0, direction = i < idx ? "back" : "forward";
    idx = i; loading = null;
    /* an iOS edge swipe already animated the page into place: don't play it twice */
    nav(location.href, { push: false, direction, key: direction === "back" ? opened : undefined, kind: e.hasUAVisualTransition ? "none" : undefined })
      .then(t => t?.updateCallbackDone).catch(() => location.reload());
  };
  const onOpen = e => { opened = e.target.closest?.("[data-pt-key]")?.dataset.ptKey ?? opened; };
  document.addEventListener("click", onOpen, true);
  document.addEventListener("click", onClick);
  addEventListener("popstate", onPop);
  return {
    navigate: (url, opts) => nav(new URL(url, location.href).href, opts),
    get index() { return idx; }, get top() { return top; }, get current() { return current; },
    destroy() { document.removeEventListener("click", onOpen, true); document.removeEventListener("click", onClick); removeEventListener("popstate", onPop); },
  };
}

/* ---------- cross-document (MPA): @view-transition { navigation: auto } ---------- */
/* Load it render-blocking in <head> (<script type="module" blocking="render">): pagereveal fires before the
   first frame. The old page names the item that links to the destination; the new page names the matching
   parts, sets the direction from the Navigation API and skips the slide when the page took too long. */
export function crossDocument(o = {}) {
  const budget = o.budget ?? T.mpaBudget, kindFor = o.kind ?? (() => "slide");
  let revealed = false;
  const owner = url => {
    const path = new URL(url, location.href).pathname;
    for (const a of document.querySelectorAll("[data-pt-key] a[href], a[data-pt-key][href]")) if (new URL(a.href).pathname === path) return a.closest("[data-pt-key]");
    return document.querySelector("[data-pt-page][data-pt-key], main[data-pt-key], [data-pt-page] > [data-pt-key], main > [data-pt-key]");
  };
  const nameFor = url => { const item = owner(url); if (item) for (const el of shares(item.dataset.ptKey, item)) name(el, "pt-share-" + el.dataset.ptShare, "pt-shared"); };
  const onSwap = e => {
    if (!e.viewTransition) return;
    const to = e.activation?.entry?.url; if (!to) return;
    const page = $(config.page);
    if (page) name(page, "pt-page");
    document.querySelectorAll(config.chrome).forEach((el, i) => name(el, "pt-chrome-" + (el.dataset.ptChrome || i), "pt-chrome"));
    if (!reduced()) nameFor(to);
  };
  const onReveal = e => {
    /* the first reveal is a fresh load, timed from the click (timeOrigin); later ones are back/forward cache
       restores, which are instant whatever performance.now() says */
    const fresh = !revealed; revealed = true;
    if (!e.viewTransition) return;
    const act = typeof navigation !== "undefined" ? navigation.activation : null;
    if (!act?.from) return;
    if (fresh && performance.now() > budget) { e.viewTransition.skipTransition(); fadeIn($(config.page)); return; }
    const dir = act.navigationType === "traverse" ? (act.entry.index < act.from.index ? "back" : "forward") : act.navigationType === "push" ? hierarchy(act.entry.url, act.from.url) : "none";
    if (dir === "none") { e.viewTransition.skipTransition(); return; }
    const kind = reduced() ? config.reduce : kindFor(act.entry.url, act.from.url);
    if (kind === "none") { e.viewTransition.skipTransition(); return; }
    const page = $(config.page);
    vars(kind, dir, page);
    if (page) name(page, "pt-page");
    document.querySelectorAll(config.chrome).forEach((el, i) => name(el, "pt-chrome-" + (el.dataset.ptChrome || i), "pt-chrome"));
    if (kind !== "fade") nameFor(act.from.url);
    try { e.viewTransition.types?.add("pt-" + dir); } catch {}
    e.viewTransition.finished.finally(() => { clearNames(); unvars(); });
    if (config.focus) addEventListener("DOMContentLoaded", () => focusNew($(config.page), dir), { once: true });
  };
  /* a page restored from the back/forward cache still has the names it was given when it was left */
  const onShow = e => { if (e.persisted) { clearNames(); unvars(); } };
  addEventListener("pageswap", onSwap);
  addEventListener("pagereveal", onReveal);
  addEventListener("pageshow", onShow);
  return { destroy() { removeEventListener("pageswap", onSwap); removeEventListener("pagereveal", onReveal); removeEventListener("pageshow", onShow); } };
}

/* ---------- loading flags from your router ---------- */
let pendingSince = 0;
/* pending(true) when a router navigation starts loading, pending(false) when it lands: transitions the router
   starts after more than the budget get html[data-pt-late], which the CSS turns into a plain fade */
export function pending(on) {
  if (on) { pendingSince = performance.now(); delete html().dataset.ptLate; return; }
  if (pendingSince && performance.now() - pendingSince > config.budget) html().dataset.ptLate = "";
  pendingSince = 0;
}
