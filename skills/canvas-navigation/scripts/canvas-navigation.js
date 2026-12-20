// canvas-navigation.js — an infinite canvas that moves like a native app: a trackpad's two fingers
// pan, its pinch (ctrlKey wheel, Safari's gesture events, two touches) zooms, and every zoom is
// anchored to the point under the cursor; a thrown drag keeps its momentum; zoom stops at 10% and
// 800% with a rubber band that settles back; +/−, ⇧0, ⇧1 and ⇧2 step, reset, fit and frame the
// selection with an animated flight that zooms out, travels and zooms in (van Wijk and Nuij);
// space-drag and the middle button pan; a minimap draws the viewport rectangle and pans the camera;
// level of detail fades over a band of zoom instead of popping; and text stays crisp at every zoom
// (will-change only while moving, device-pixel translation at rest). Pair it with
// canvas-navigation.css. Zero dependencies.
//
//   import { canvas, minimap } from "./canvas-navigation.js";
//   const c = canvas(viewportEl, worldEl, { min: .1, max: 8, grid: gridEl, selection: () => selectedEls });
//   c.zoomToFit()                                ⇧1: flies to the content, 64 px padding, never past 100%,
//                                                fitted to what floating panels leave visible (insets)
//   c.zoomToSelection()                          ⇧2: flies to the selection, never past 200%
//   c.flyTo({ x, y, width, height })             any world rect, on the van Wijk path
//   c.zoomIn() · c.zoomOut() · c.zoomTo(1)       the next stop (10 25 50 100 200 400 800 %), 200 ms
//   c.on("change", cam => …)                     every frame the camera moves: { x, y, z }
//   minimap(mapEl, c)                            content, a viewport rectangle, click and drag to pan
//
// The math is exported on its own (toWorld, toScreen, zoomAt, fitRect, rubber, normalizeWheel,
// flight, decay, smoothstep, lodLevel) for canvases drawn with <canvas>, WebGL or React state. Every
// animation runs on one clock (performance.now and requestAnimationFrame, replaceable per instance
// to test or record frame by frame). Under prefers-reduced-motion, gestures still follow the hand
// 1:1; flights, fits and key zooms arrive at once, momentum is off, and the zoom limits are hard.

/* ---------- constants ---------- */
export const EASE = "cubic-bezier(.65,0,.25,1)", OUT = "cubic-bezier(.23,1,.32,1)";
export const T = { key: 200, fly: 240, flyPerS: 180, flyMin: 300, flyMax: 900, settle: 280, idle: 140, crisp: 150, map: 240 };
export const LIMITS = { min: 0.1, max: 8 };
export const STOPS = [0.1, 0.25, 0.5, 1, 2, 4, 8];
export const PINCH = 0.01;          // zoom = e^(−deltaY · 0.01) per ctrlKey wheel event
export const RATE = 0.998;          // momentum loses 0.2% of its speed per ms (UIScrollView's normal rate)

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const reduced = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
const el$ = (v, root) => typeof v === "string" ? (root || document).querySelector(v) : v ?? null;

/* the time source. Replace it (or pass { clock } to canvas()) to test or record frame by frame */
export const clock = {
  now: () => performance.now(),
  frame: cb => requestAnimationFrame(cb),
  cancel: id => cancelAnimationFrame(id),
};

/* a cubic-bezier as a function, for the animations this module runs itself */
export function bezier(x1, y1, x2, y2) {
  const B = (a, b, s) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
  return t => {
    if (t <= 0) return 0; if (t >= 1) return 1;
    let lo = 0, hi = 1; for (let i = 0; i < 28; i++) { const m = (lo + hi) / 2; B(x1, x2, m) < t ? lo = m : hi = m; }
    return B(y1, y2, (lo + hi) / 2);
  };
}
const ease = bezier(.65, 0, .25, 1), easeOut = bezier(.23, 1, .32, 1);

/* ---------- camera math ----------
   A camera is { x, y, z }: screen = world · z + (x, y), in the viewport's own CSS px. */
export const toScreen = (c, [wx, wy]) => [wx * c.z + c.x, wy * c.z + c.y];
export const toWorld = (c, [sx, sy]) => [(sx - c.x) / c.z, (sy - c.y) / c.z];
/* zoom to z2 keeping the world point under screen point p exactly where it is */
export const zoomAt = (c, [px, py], z2) => ({ x: px - (px - c.x) * (z2 / c.z), y: py - (py - c.y) * (z2 / c.z), z: z2 });
/* the camera that shows world rect r centred in a view of w × h, with padding, capped at max. insets
   are the parts of the view that floating panels cover (a toolbar, a layers panel, the minimap): the
   rect is fitted and centred in what's left, so nothing you asked to see ends up under a panel */
export function fitRect(r, w, h, { padding = 64, max = 1, min = LIMITS.min, insets } = {}) {
  const { top = 0, right = 0, bottom = 0, left = 0 } = insets ?? {}, aw = w - left - right, ah = h - top - bottom;
  const z = clamp(Math.min((aw - 2 * padding) / Math.max(1, r.width), (ah - 2 * padding) / Math.max(1, r.height)), min, max);
  return { x: left + aw / 2 - (r.x + r.width / 2) * z, y: top + ah / 2 - (r.y + r.height / 2) * z, z };
}
/* the world rect the camera shows */
export const visible = (c, w, h) => ({ x: -c.x / c.z, y: -c.y / c.z, width: w / c.z, height: h / c.z });
export const union = rs => {
  const a = rs.filter(Boolean); if (!a.length) return null;
  const x = Math.min(...a.map(r => r.x)), y = Math.min(...a.map(r => r.y));
  return { x, y, width: Math.max(...a.map(r => r.x + r.width)) - x, height: Math.max(...a.map(r => r.y + r.height)) - y };
};

/* the rubber band past the zoom limits, in log space so it feels the same at 10% and at 800%:
   resistance grows with the overshoot and never passes `stretch` (25%) beyond the limit */
export function rubber(z, min = LIMITS.min, max = LIMITS.max, stretch = 1.25) {
  const band = (o, d) => d * (1 - 1 / (o * 0.55 / d + 1)), D = Math.log(stretch), L = Math.log(z);
  if (L > Math.log(max)) return max * Math.exp(band(L - Math.log(max), D));
  if (L < Math.log(min)) return min / Math.exp(band(Math.log(min) - L, D));
  return z;
}

/* a wheel event in px, and what it means: a pinch (ctrlKey: trackpad pinch, or Ctrl + mouse wheel)
   zooms; everything else pans. Shift + a vertical mouse wheel pans sideways (Windows, Linux). */
export function normalizeWheel(e, page = 800) {
  const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? page : 1;
  let dx = e.deltaX * k, dy = e.deltaY * k;
  if (e.shiftKey && !dx && !e.ctrlKey) { dx = dy; dy = 0; }
  return { dx, dy, pinch: !!(e.ctrlKey || e.metaKey) };
}
/* a pinch's wheel delta as a zoom factor; one Ctrl + mouse-wheel notch (deltaY 100) is held to ×1.35 */
export const pinchFactor = dy => Math.exp(-clamp(dy, -30, 30) * PINCH);

/* the next zoom stop above or below z (a 2% tolerance, so 99.5% → 200%, not 100%) */
export const nextStop = (z, dir, stops = STOPS) => dir > 0 ? stops.find(s => s > z * 1.02) ?? stops.at(-1) : [...stops].reverse().find(s => s < z / 1.02) ?? stops[0];

/* ---------- the flight ----------
   van Wijk and Nuij's smooth zoom-and-pan path ("Smooth and efficient zooming and panning", 2003):
   between two far-apart views it zooms out, travels and zooms back in, so the viewer always sees
   where they are going. Cameras are reduced to the view's centre in world px and its width in world
   px. rho 1.4: lower travels lower, higher zooms out further. Returns the duration in ms and at(u),
   u from 0 to 1 along the path (ease it yourself). */
export function flight(from, to, w, h, { rho = 1.4, base = T.fly, perS = T.flyPerS, min = T.flyMin, max = T.flyMax } = {}) {
  const c0 = toWorld(from, [w / 2, h / 2]), c1 = toWorld(to, [w / 2, h / 2]), w0 = w / from.z, w1 = w / to.z;
  const dx = c1[0] - c0[0], dy = c1[1] - c0[1], d2 = dx * dx + dy * dy, d1 = Math.sqrt(d2), r2 = rho * rho, r4 = r2 * r2;
  let S, at;
  if (d1 < 1e-6 * w0) {
    S = Math.abs(Math.log(w1 / w0)) / rho;
    at = u => { const ww = w0 * Math.exp(Math.log(w1 / w0) * u); return [c0[0] + dx * u, c0[1] + dy * u, ww]; };
  } else {
    const b0 = (w1 * w1 - w0 * w0 + r4 * d2) / (2 * w0 * r2 * d1), b1 = (w1 * w1 - w0 * w0 - r4 * d2) / (2 * w1 * r2 * d1);
    const q0 = Math.log(Math.sqrt(b0 * b0 + 1) - b0), q1 = Math.log(Math.sqrt(b1 * b1 + 1) - b1);
    S = (q1 - q0) / rho;
    at = u => {
      const s = u * S, ch = Math.cosh(q0), k = w0 / (r2 * d1) * (ch * Math.tanh(rho * s + q0) - Math.sinh(q0));
      return [c0[0] + k * dx, c0[1] + k * dy, w0 * ch / Math.cosh(rho * s + q0)];
    };
  }
  const duration = clamp(base + perS * S, min, max);   // 240 ms + 180 ms per unit of path, 300–900 ms
  return {
    S, duration,
    at: u => { if (u >= 1) return { ...to }; const [cx, cy, ww] = at(u), z = w / ww; return { x: w / 2 - cx * z, y: h / 2 - cy * z, z }; },
  };
}

/* ---------- momentum ----------
   a release velocity (px/ms) decays by RATE every ms: x(t) = v · τ · (1 − RATE^t), τ = −1 / ln RATE
   (≈ 500 ms, so a 1 px/ms throw travels about 500 px). Ends when the speed falls under 0.01 px/ms. */
export function decay([vx, vy], { rate = RATE, stop = 0.01 } = {}) {
  const tau = -1 / Math.log(rate), v = Math.hypot(vx, vy);
  const duration = v > stop ? tau * Math.log(v / stop) : 0;
  return { duration, distance: [vx * tau, vy * tau], at: t => { const k = tau * (1 - Math.exp(-Math.min(t, duration) / tau)); return [vx * k, vy * k]; } };
}
/* release velocity from the last 100 ms of samples [t, x, y], by least squares; 0 after a 40 ms rest */
export function velocity(samples, now) {
  const s = samples.filter(p => now - p[0] <= 100);
  if (s.length < 2 || now - s.at(-1)[0] > 40) return [0, 0];
  const n = s.length, mt = s.reduce((a, p) => a + p[0], 0) / n, mx = s.reduce((a, p) => a + p[1], 0) / n, my = s.reduce((a, p) => a + p[2], 0) / n;
  let tt = 0, tx = 0, ty = 0;
  for (const [t, x, y] of s) { tt += (t - mt) ** 2; tx += (t - mt) * (x - mx); ty += (t - mt) * (y - my); }
  if (!tt) return [0, 0];
  const v = [tx / tt, ty / tt], sp = Math.hypot(...v), cap = 5;
  return sp > cap ? [v[0] / sp * cap, v[1] / sp * cap] : v;
}

/* ---------- level of detail ----------
   detail fades in over a band of zoom, tied to the gesture, never at a threshold:
   smoothstep(a, b, z) is 0 below a, 1 above b. lodLevel names the level with 8% hysteresis, for
   mounting and unmounting heavy content (which can't fade) without flicker at the edge. */
export const smoothstep = (a, b, z) => { const t = clamp((z - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export const LOD = { far: 0.35, near: 0.75 };      // below far: shapes only; far to near: titles; above near: everything
export function lodLevel(z, prev, { far = LOD.far, near = LOD.near, hysteresis = 0.08 } = {}) {
  const up = 1 + hysteresis, dn = 1 - hysteresis;
  if (prev === "far") return z > near * up ? "near" : z > far * up ? "mid" : "far";
  if (prev === "near") return z < far * dn ? "far" : z < near * dn ? "mid" : "near";
  return z < far * dn ? "far" : z > near * up ? "near" : "mid";
}

/* ---------- geometry of the page ---------- */
/* the viewport may sit inside CSS zoom or a scaled preview: event coordinates are visual px, the
   camera works in the viewport's layout px. k converts one into the other */
const scaleOf = el => { const w = el.offsetWidth; return w ? el.getBoundingClientRect().width / w : 1; };
/* an element's rect in world px (it must be laid out inside the world, untransformed) */
export function worldRect(el, world) {
  let x = 0, y = 0, n = el;
  while (n && n !== world) { x += n.offsetLeft; y += n.offsetTop; n = n.offsetParent; }
  return { x, y, width: el.offsetWidth, height: el.offsetHeight };
}
const isTyping = t => t?.closest?.("input, textarea, select, [contenteditable=''], [contenteditable='true'], [role=textbox]");

/* ---------- the controller ---------- */
export function canvas(viewport, world, opts = {}) {
  viewport = el$(viewport); world = el$(world);
  const o = {
    min: LIMITS.min, max: LIMITS.max, stops: STOPS, padding: 64, fitMax: 1, selectionMax: 2, wheel: "pan", capture: "always",
    keys: viewport, items: "[data-cn-item]", grid: null, gridSize: 24, gridGap: 16, lod: LOD, rho: 1.4,
    clock, momentum: true, rubber: true, ...opts,
  };
  const ck = o.clock, grid = el$(o.grid), listeners = new Set();
  let cam = { x: 0, y: 0, z: 1, ...o.camera }, raw = Math.log(cam.z), anim = null, frameId = 0, lod = null;
  let lastPointer = null, space = false, tool = o.tool ?? "select", moving = 0, lastMove = -1e9, pinchEnd = 0, pinchAt = null;
  const W = () => viewport.clientWidth, H = () => viewport.clientHeight;
  const dpr = () => (globalThis.devicePixelRatio || 1) * scaleOf(viewport);
  const local = e => { const r = viewport.getBoundingClientRect(), k = r.width / (viewport.offsetWidth || r.width) || 1; return [(e.clientX - r.left) / k - viewport.clientLeft, (e.clientY - r.top) / k - viewport.clientTop]; };
  const centre = () => [W() / 2, H() / 2];

  viewport.classList.add("cn-viewport"); world.classList.add("cn-world");
  if (!viewport.hasAttribute("tabindex")) viewport.tabIndex = 0;
  viewport.dataset.cnTool = tool;

  /* one frame loop for everything that moves: animations, the gesture-end timer, the crisp timer */
  function loop() {
    frameId = 0;
    const now = ck.now();
    if (anim) {
      const u = Math.min(1, (now - anim.t0) / Math.max(1, anim.duration));
      cam = anim.step(u, now - anim.t0); raw = Math.log(cam.z);
      if (u >= 1) { const done = anim.done; anim = null; done?.(); }
      touch(now);
    }
    if (pinchEnd && now >= pinchEnd) { pinchEnd = 0; settle(); }
    paint(now);
    if (anim || pinchEnd || moving) frameId = ck.frame(loop);
  }
  const wake = () => { if (!frameId) frameId = ck.frame(loop); };
  const touch = (now = ck.now()) => { lastMove = now; moving = 1; };

  /* writes only: transform, custom properties, the grid's background, then listeners (the minimap).
   will-change: transform while moving (one composited layer, cheap frames), removed 150 ms after the
   last change so the browser re-rasterises the text at its new size; at rest the translation is
   rounded to device pixels, so 1 px lines and text stems land on whole pixels. */
  function paint(now = ck.now()) {
    const resting = now - lastMove >= T.crisp && !anim && !pinchEnd;
    if (resting && moving) { moving = 0; const p = dpr(); cam = { ...cam, x: Math.round(cam.x * p) / p, y: Math.round(cam.y * p) / p }; }
    world.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(${cam.z})`;
    world.style.willChange = moving ? "transform" : "";
    const s = viewport.style;
    s.setProperty("--cn-z", cam.z); s.setProperty("--cn-inv", 1 / cam.z);
    s.setProperty("--cn-lod-1", smoothstep(o.lod.far * 0.85, o.lod.far * 1.3, cam.z).toFixed(4));
    s.setProperty("--cn-lod-2", smoothstep(o.lod.near * 0.8, o.lod.near * 1.15, cam.z).toFixed(4));
    const next = lodLevel(cam.z, lod, o.lod); if (next !== lod) { lod = next; viewport.dataset.lod = lod; }
    if (grid) paintGrid();
    viewport.toggleAttribute("data-cn-moving", !!moving);
    for (const fn of listeners) fn(cam, api);
  }
  /* dots every 24 world px; below 16 screen px apart they double (48, 96 …), the finer level fading
   out across the band so the grid never pops; dots stay 1 px on screen */
  function paintGrid() {
    let s = o.gridSize * cam.z; while (s < o.gridGap) s *= 2; while (s >= o.gridGap * 2) s /= 2;
    const fine = smoothstep(o.gridGap, o.gridGap * 2, s), S = s * 2, gs = grid.style;
    gs.backgroundSize = `${S}px ${S}px, ${s}px ${s}px`;
    gs.backgroundPosition = `${(cam.x % S) - S / 2}px ${(cam.y % S) - S / 2}px, ${(cam.x % s) - s / 2}px ${(cam.y % s) - s / 2}px`;
    gs.setProperty("--cn-dot-fine", (fine * 100).toFixed(1) + "%");
  }

  function set(next, { quiet } = {}) {
    cam = { ...next }; raw = Math.log(cam.z);
    if (!quiet) touch();
    paint(); wake();
  }
  const stop = () => { anim = null; };
  const limit = z => clamp(z, o.min, o.max);

  /* one animation at a time: a new gesture or command takes over from wherever the camera is */
  function animate(step, duration, done) {
    if (reduced() || duration <= 0) { anim = null; cam = step(1, duration); raw = Math.log(cam.z); touch(); paint(); done?.(); wake(); return Promise.resolve(); }
    return new Promise(res => { anim = { t0: ck.now(), duration, step, done: () => { done?.(); res(); } }; touch(); wake(); });
  }
  /* animated zoom around a fixed screen point: z eases in log space, so 25% → 50% feels like 100% → 200% */
  function zoomTo(z, { at = centre(), duration = T.key } = {}) {
    const from = { ...cam }, L0 = Math.log(cam.z), L1 = Math.log(limit(z));
    return animate(u => zoomAt(from, at, Math.exp(L0 + (L1 - L0) * easeOut(u))), duration);
  }
  function flyTo(target, { duration, padding = o.padding, max = o.selectionMax } = {}) {
    const insets = typeof o.insets === "function" ? o.insets() : o.insets;
    const to = "z" in target ? { ...target, z: limit(target.z) } : fitRect(target, W(), H(), { padding, max: Math.min(max, o.max), min: o.min, insets });
    const f = flight(cam, to, W(), H(), { rho: o.rho });
    return animate(u => f.at(ease(u)), duration ?? f.duration);
  }
  const contentBounds = () => o.bounds?.() ?? union([...world.querySelectorAll(o.items)].map(el => worldRect(el, world)));
  const zoomToFit = (x = {}) => { const b = contentBounds(); return b ? flyTo(b, { max: o.fitMax, ...x }) : Promise.resolve(); };
  function zoomToSelection(x = {}) {
    const sel = (x.items ?? o.selection?.() ?? []).map(s => s instanceof Element ? worldRect(s, world) : s);
    const b = union(sel); return b ? flyTo(b, { max: o.selectionMax, ...x }) : zoomToFit(x);
  }
  /* when a pinch or a wheel zoom ends past a limit, ease back to it around the last pointer */
  function settle() {
    const z = limit(cam.z); if (Math.abs(z - cam.z) < 1e-6) { raw = Math.log(cam.z); return; }
    const from = { ...cam }, at = pinchAt ?? centre(), L0 = Math.log(cam.z), L1 = Math.log(z);
    animate(u => zoomAt(from, at, Math.exp(L0 + (L1 - L0) * easeOut(u))), T.settle);
  }

  /* a pinch step: the raw zoom accumulates, what's shown is rubber-banded past the limits */
  function pinchBy(f, at) {
    stop(); raw += Math.log(f);
    const z = o.rubber && !reduced() ? rubber(Math.exp(raw), o.min, o.max) : limit(Math.exp(raw));
    if (!o.rubber || reduced()) raw = Math.log(z);
    cam = zoomAt(cam, at, z); pinchAt = at; touch(); pinchEnd = ck.now() + T.idle; wake(); paint();
  }
  const panBy = (dx, dy) => { stop(); cam = { ...cam, x: cam.x + dx, y: cam.y + dy }; touch(); paint(); wake(); };

  /* ---------- input ---------- */
  /* wheel: { passive: false } on the viewport itself, so preventDefault() works. Chrome makes wheel
   listeners on window, document and body passive by default, and React's onWheel is passive, so a
   pinch there zooms the whole page instead of the canvas. */
  function onWheel(e) {
    const p = local(e), w = normalizeWheel(e, H()); lastPointer = p;
    /* a canvas embedded in a scrolling page (capture: "focus") lets plain scrolls through to the page
       until it's clicked or focused; a pinch is always the canvas's */
    if (o.capture === "focus" && !w.pinch && !viewport.contains(document.activeElement)) return;
    e.preventDefault();
    if (w.pinch) return pinchBy(pinchFactor(w.dy), p);
    if (o.wheel === "zoom") return pinchBy(pinchFactor(w.dy / 3), p);    // maps-style: the wheel zooms
    panBy(-w.dx, -w.dy);                                                 // trackpads bring their own momentum
  }
  /* Safari's trackpad pinch: gesture events, scale relative to the gesture's start */
  let g0 = 1;
  const onGestureStart = e => { e.preventDefault(); g0 = Math.exp(raw); };
  const onGestureChange = e => { e.preventDefault(); const p = local(e); lastPointer = p; pinchBy(g0 * e.scale / Math.exp(raw), p); };
  const onGestureEnd = e => { e.preventDefault(); };

  /* pointers: the hand tool, space-drag or the middle button pan; one finger on the canvas pans,
   two fingers pinch around their midpoint; a thrown pan keeps its momentum */
  const pts = new Map(); let drag = null;
  const wantsPan = e => e.button === 1 || (e.button === 0 && (space || tool === "hand")) || (e.pointerType === "touch" && !e.target.closest?.("[data-cn-drag]"));
  function onDown(e) {
    lastPointer = local(e);
    if (e.pointerType === "touch") pts.set(e.pointerId, lastPointer);
    if (pts.size === 2) { startPinch(); return; }
    if (!wantsPan(e)) return;
    e.preventDefault(); stop();
    try { viewport.setPointerCapture(e.pointerId); } catch {}
    drag = { id: e.pointerId, last: lastPointer, samples: [[ck.now(), ...lastPointer]] };
    viewport.dataset.cnPanning = "";
  }
  function onMove(e) {
    const p = local(e); lastPointer = p;
    if (pts.has(e.pointerId)) { pts.set(e.pointerId, p); if (pts.size === 2 && pinch) return movePinch(); }
    if (!drag || e.pointerId !== drag.id) return;
    const evs = e.getCoalescedEvents?.() ?? [];
    for (const c of evs.length ? evs : [e]) { const q = local(c); drag.samples.push([ck.now(), ...q]); }
    if (drag.samples.length > 32) drag.samples.splice(0, drag.samples.length - 32);
    panBy(p[0] - drag.last[0], p[1] - drag.last[1]); drag.last = p;
  }
  function onUp(e) {
    pts.delete(e.pointerId);
    if (pinch && pts.size < 2) { pinch = null; settle(); }
    if (!drag || e.pointerId !== drag.id) return;
    const v = e.type === "pointercancel" ? [0, 0] : velocity(drag.samples, ck.now()); drag = null;
    delete viewport.dataset.cnPanning;
    if (o.momentum && !reduced() && Math.hypot(...v) > 0.05) {
      const d = decay(v), from = { ...cam };
      animate((u, t) => { const [dx, dy] = d.at(t); return { ...from, x: from.x + dx, y: from.y + dy }; }, d.duration);
    }
  }
  let pinch = null;
  const mid = () => { const [a, b] = [...pts.values()]; return { c: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], d: Math.hypot(a[0] - b[0], a[1] - b[1]) }; };
  function startPinch() { drag = null; stop(); pinch = mid(); }
  function movePinch() {
    const m = mid(); panBy(m.c[0] - pinch.c[0], m.c[1] - pinch.c[1]);
    if (pinch.d > 0) pinchBy(m.d / pinch.d, m.c);
    pinchEnd = 0; pinch = m;
  }

  /* keys: + and − step through the stops around the viewport's centre, ⇧0 100%, ⇧1 fit, ⇧2
   selection; space held turns any tool into the hand. Never while typing, and space still presses
   a focused button. */
  function onKey(e) {
    if (isTyping(e.target) || e.altKey) return;
    if (e.key === " " && e.target !== viewport && e.target.closest?.("button, a[href], [role=button], summary")) return;
    const mod = e.metaKey || e.ctrlKey, k = e.key, c = e.code;
    let handled = true;
    if (k === " " && !mod) { if (!e.repeat && !space) { space = true; viewport.dataset.cnTool = "hand"; } }
    else if ((k === "+" || k === "=" || c === "NumpadAdd")) zoomTo(nextStop(cam.z, 1, o.stops), { at: centre() });
    else if ((k === "-" || k === "_" || c === "NumpadSubtract")) zoomTo(nextStop(cam.z, -1, o.stops), { at: centre() });
    else if (e.shiftKey && c === "Digit0" || mod && k === "0") zoomTo(1, { at: centre() });
    else if (e.shiftKey && c === "Digit1") zoomToFit();
    else if (e.shiftKey && c === "Digit2") zoomToSelection();
    else handled = false;
    if (handled) e.preventDefault();
  }
  function onKeyUp(e) { if (e.key === " " && space) { space = false; viewport.dataset.cnTool = tool; } }
  const onBlur = () => { space = false; viewport.dataset.cnTool = tool; };

  const keys = el$(o.keys) ?? viewport;
  viewport.addEventListener("wheel", onWheel, { passive: false });
  viewport.addEventListener("gesturestart", onGestureStart);
  viewport.addEventListener("gesturechange", onGestureChange);
  viewport.addEventListener("gestureend", onGestureEnd);
  viewport.addEventListener("pointerdown", onDown);
  viewport.addEventListener("pointermove", onMove);
  viewport.addEventListener("pointerup", onUp);
  viewport.addEventListener("pointercancel", onUp);
  viewport.addEventListener("auxclick", e => e.button === 1 && e.preventDefault());
  keys.addEventListener("keydown", onKey);
  keys.addEventListener("keyup", onKeyUp);
  globalThis.addEventListener?.("blur", onBlur);
  paint();

  const api = {
    get camera() { return { ...cam }; },
    viewport, world,
    get lod() { return lod; },
    get size() { return [W(), H()]; },
    get tool() { return tool; },
    set tool(t) { tool = t; if (!space) viewport.dataset.cnTool = t; },
    set, panBy, zoomTo, flyTo, zoomToFit, zoomToSelection, contentBounds, stop,
    zoomIn: x => zoomTo(nextStop(cam.z, 1, o.stops), x), zoomOut: x => zoomTo(nextStop(cam.z, -1, o.stops), x),
    zoomBy: (f, at = centre()) => pinchBy(f, at),
    toWorld: p => toWorld(cam, p), toScreen: p => toScreen(cam, p), visible: () => visible(cam, W(), H()),
    worldRect: el => worldRect(el, world),
    on(type, fn) { if (type === "change") { listeners.add(fn); fn(cam, api); } return () => listeners.delete(fn); },
    paint: () => paint(),
    destroy() {
      if (frameId) ck.cancel(frameId); frameId = 0; anim = null; listeners.clear();
      viewport.removeEventListener("wheel", onWheel); viewport.removeEventListener("gesturestart", onGestureStart);
      viewport.removeEventListener("gesturechange", onGestureChange); viewport.removeEventListener("gestureend", onGestureEnd);
      viewport.removeEventListener("pointerdown", onDown); viewport.removeEventListener("pointermove", onMove);
      viewport.removeEventListener("pointerup", onUp); viewport.removeEventListener("pointercancel", onUp);
      keys.removeEventListener("keydown", onKey); keys.removeEventListener("keyup", onKeyUp); globalThis.removeEventListener?.("blur", onBlur);
    },
  };
  return api;
}

/* ---------- the minimap ----------
   The content as small shapes (each item's data-cn-tone picks its fill), the viewport as a rectangle
   that moves with every frame of the camera, clipped to the map. Click to centre the camera there
   (240 ms), drag the rectangle to pan 1:1 in map scale. The map's scale is fixed by the content
   (padded 8%), so it never rescales while you move. */
export function minimap(el, ctrl, { items = "[data-cn-item]", world = ctrl.world, padding = 0.08, bounds } = {}) {
  el = el$(el); el.classList.add("cn-minimap");
  const ns = "http://www.w3.org/2000/svg", svg = document.createElementNS(ns, "svg"), shapes = document.createElementNS(ns, "g");
  const view = document.createElementNS(ns, "rect"); view.setAttribute("class", "cn-minimap-view");
  svg.append(shapes, view); el.replaceChildren(svg);
  let map, k = 1;
  function layout() {
    const w = el.clientWidth, h = el.clientHeight;
    const rects = world ? [...el$(world).querySelectorAll(items)].map(n => ({ n, r: worldRect(n, el$(world)) })) : [];
    const b = bounds?.() ?? ctrl.contentBounds(); if (!b) return;
    const pb = { x: b.x - b.width * padding, y: b.y - b.height * padding, width: b.width * (1 + 2 * padding), height: b.height * (1 + 2 * padding) };
    k = Math.min(w / pb.width, h / pb.height);
    map = { x: pb.x - (w / k - pb.width) / 2, y: pb.y - (h / k - pb.height) / 2, w, h };
    svg.setAttribute("viewBox", `0 0 ${w} ${h}`); svg.setAttribute("width", w); svg.setAttribute("height", h);
    shapes.replaceChildren(...rects.map(({ n, r }) => {
      const s = document.createElementNS(ns, "rect");
      s.setAttribute("x", ((r.x - map.x) * k).toFixed(2)); s.setAttribute("y", ((r.y - map.y) * k).toFixed(2));
      s.setAttribute("width", Math.max(1, r.width * k).toFixed(2)); s.setAttribute("height", Math.max(1, r.height * k).toFixed(2));
      s.setAttribute("rx", Math.min(2, r.width * k / 4).toFixed(2)); s.setAttribute("class", "cn-minimap-item"); if (n.dataset.cnTone) s.dataset.tone = n.dataset.cnTone;
      return s;
    }));
  }
  function draw() {
    if (!map) return;
    const v = ctrl.visible();
    let x0 = (v.x - map.x) * k, y0 = (v.y - map.y) * k, x1 = x0 + v.width * k, y1 = y0 + v.height * k;
    x0 = clamp(x0, 1, map.w - 1); y0 = clamp(y0, 1, map.h - 1); x1 = clamp(x1, 1, map.w - 1); y1 = clamp(y1, 1, map.h - 1);
    view.setAttribute("x", x0.toFixed(2)); view.setAttribute("y", y0.toFixed(2));
    view.setAttribute("width", Math.max(2, x1 - x0).toFixed(2)); view.setAttribute("height", Math.max(2, y1 - y0).toFixed(2));
  }
  const toMapWorld = e => { const r = el.getBoundingClientRect(), s = r.width / el.offsetWidth || 1; return [(e.clientX - r.left) / s / k + map.x, (e.clientY - r.top) / s / k + map.y]; };
  let dragging = null;
  function down(e) {
    if (!map) return; e.preventDefault(); e.stopPropagation();
    try { el.setPointerCapture(e.pointerId); } catch {}
    const p = toMapWorld(e), v = ctrl.visible(), inside = p[0] >= v.x && p[0] <= v.x + v.width && p[1] >= v.y && p[1] <= v.y + v.height;
    if (!inside) {   // click outside the rectangle: centre the camera there
      const c = ctrl.camera, [w, h] = ctrl.size;
      ctrl.flyTo({ x: w / 2 - p[0] * c.z, y: h / 2 - p[1] * c.z, z: c.z }, { duration: T.map });
    }
    dragging = { p, id: e.pointerId };
  }
  function move(e) {
    if (!dragging || e.pointerId !== dragging.id) return;
    const p = toMapWorld(e), c = ctrl.camera;
    ctrl.panBy(-(p[0] - dragging.p[0]) * c.z, -(p[1] - dragging.p[1]) * c.z); dragging.p = p;
  }
  const up = e => { if (dragging && e.pointerId === dragging.id) dragging = null; };
  el.addEventListener("pointerdown", down); el.addEventListener("pointermove", move);
  el.addEventListener("pointerup", up); el.addEventListener("pointercancel", up);
  layout();
  const off = ctrl.on("change", draw);
  return { layout: () => { layout(); draw(); }, draw, destroy() { off(); el.removeEventListener("pointerdown", down); el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); el.removeEventListener("pointercancel", up); } };
}

/* ---------- a zoom readout ----------
   "38%" for a button or a pill: whole percents, never "37.9%"; under 10%, one decimal */
export const percent = z => { const p = z * 100; return (p < 10 ? p.toFixed(1) : Math.round(p)) + "%"; };
