// Pair a native popover with a button using popovertarget. The caller owns their markup.
export function anchorPopover(trigger, panel) {
  const events = new AbortController();
  const { signal } = events;
  function position() {
    if (!panel.matches(':popover-open')) return;
    const a = trigger.getBoundingClientRect();
    // Offset dimensions remain stable while the surface scales on entry.
    const bounds = { width: panel.offsetWidth, height: panel.offsetHeight };
    const gap = 6, edge = 8;
    const left = Math.max(edge, Math.min(a.left, document.documentElement.clientWidth - bounds.width - edge));
    const below = a.bottom + gap;
    const above = a.top - gap - bounds.height;
    const top = below + bounds.height <= window.innerHeight - edge || above < edge ? below : above;
    const originX = Math.max(0, Math.min(bounds.width, a.left + a.width / 2 - left));
    panel.style.setProperty('--sa-origin-x', originX + 'px');
    panel.style.setProperty('--sa-origin-y', top < a.top ? '100%' : '0%');
    panel.style.left = left + 'px';
    panel.style.top = Math.max(edge, Math.min(top, window.innerHeight - bounds.height - edge)) + 'px';
  }
  panel.addEventListener('toggle', position, { signal });
  window.addEventListener('resize', position, { signal });
  document.addEventListener('scroll', position, { capture:true, passive:true, signal });
  const observer = new ResizeObserver(position);
  observer.observe(panel);
  observer.observe(trigger);
  position();
  return () => { observer.disconnect(); events.abort(); };
}

// The native dialog still owns focus, Escape, inert background and returnValue.
export function showGlassDialog(dialog, trigger = document.activeElement) {
  const anchor = trigger?.getBoundingClientRect();
  dialog.showModal();
  if (!anchor) return;
  const x = anchor.left + anchor.width / 2 - window.innerWidth / 2;
  const y = anchor.top + anchor.height / 2 - window.innerHeight / 2;
  const clamp = (n,min,max) => Math.max(min,Math.min(max,n));
  dialog.style.setProperty("--sa-origin-x", clamp(50+100*x/dialog.offsetWidth,10,90)+"%");
  dialog.style.setProperty("--sa-origin-y", clamp(50+100*y/dialog.offsetHeight,10,90)+"%");
  dialog.style.setProperty("--sa-shift-x", clamp(x*.06,-14,14)+"px");
  dialog.style.setProperty("--sa-shift-y", clamp(y*.06,-14,14)+"px");
}

// Older top-layer implementations remove the native surface immediately on close.
// Let only its inert material finish contracting after focus has already returned.
export function bindGlassExits(root = document) {
  if (CSS.supports("overlay: auto")) return () => {};
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let stop = () => {};
  function onToggle(event) {
    const surface = event.target;
    if (!surface.matches?.(".sa-glass-surface")) return;
    stop();
    if (event.newState !== "closed" || reduced.matches) return;
    const box = surface.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const style = getComputedStyle(surface);
    const shell = document.createElement("div");
    shell.className = "sa-glass-surface sa-exit-shell";
    shell.inert = true;
    shell.setAttribute("aria-hidden", "true");
    Object.assign(shell.style, {
      position: "fixed", pointerEvents: "none", zIndex: "2147483646",
      left: box.left + "px", top: box.top + "px", width: box.width + "px",
      height: box.height + "px", boxSizing: "border-box", borderRadius: style.borderRadius,
      transformOrigin: style.transformOrigin
    });
    document.body.append(shell);
    const animation = shell.animate([
      { opacity: Number(style.opacity) * .75, transform: "none" },
      { opacity: 0, transform: style.getPropertyValue("--sa-fold").trim() || "scale(.96)" }
    ], { duration: 150, easing: "cubic-bezier(.4,0,.8,.6)", fill: "both" });
    function clear() {
      animation.cancel();
      shell.remove();
      stop = () => {};
    }
    stop = clear;
    animation.onfinish = clear;
  }
  function preferenceChanged() { if (reduced.matches) stop(); }
  root.addEventListener("beforetoggle", onToggle, true);
  reduced.addEventListener("change", preferenceChanged);
  return () => {
    root.removeEventListener("beforetoggle", onToggle, true);
    reduced.removeEventListener("change", preferenceChanged);
    stop();
  };
}
