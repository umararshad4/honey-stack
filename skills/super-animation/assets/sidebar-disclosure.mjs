// The original navigation controls remain mounted in both presentations.
export function bindSidebarDisclosure(button, slot) {
  const tip = document.createElement("div");
  tip.className = "sa-rail-tip";
  tip.setAttribute("role", "tooltip");
  tip.hidden = true;
  document.body.append(tip);
  const events = new AbortController();
  const {signal} = events;
  let anchor = null;
  let timer;
  function hide() {
    clearTimeout(timer);
    anchor = null;
    tip.hidden = true;
  }
  function place() {
    if (!anchor || tip.hidden) return;
    const box = anchor.getBoundingClientRect();
    const gap = 7, pad = 8;
    const below = window.matchMedia("(max-width:600px)").matches;
    const x = below ? box.left + (box.width - tip.offsetWidth) / 2 : slot.getBoundingClientRect().right + gap;
    const y = below ? box.bottom + gap : box.top + (box.height - tip.offsetHeight) / 2;
    const left = Math.max(pad, Math.min(x, innerWidth - tip.offsetWidth - pad));
    tip.style.left = left + "px";
    tip.style.setProperty("--pin-x", Math.max(6, Math.min(tip.offsetWidth - 10, box.left + box.width / 2 - left - 3)) + "px");
    tip.style.top = Math.max(pad, Math.min(y, innerHeight - tip.offsetHeight - pad)) + "px";
  }
  function show(event) {
    const item = event.target.closest("nav [aria-label]");
    if (!slot.hasAttribute("data-compact") || !item || event.pointerType === "touch") return;
    clearTimeout(timer);
    const delay = event.type === "focusin" || !tip.hidden ? 0 : 160;
    anchor = item;
    timer = setTimeout(() => {
      tip.textContent = item.getAttribute("aria-label");
      tip.hidden = false;
      place();
    }, delay);
  }
  function leave(event) {
    if (!anchor || anchor.contains(event.relatedTarget) || tip.contains(event.relatedTarget)) return;
    clearTimeout(timer);
    if (event.type === "pointerout" && anchor.matches(":focus-visible")) return;
    timer = setTimeout(hide, 130);
  }
  function setOpen(open) {
    hide();
    slot.toggleAttribute("data-compact", !open);
    button.setAttribute("aria-expanded", String(open));
    const label = open ? "Collapse sidebar" : "Expand sidebar";
    button.setAttribute("aria-label", label);
    button.title = label;
  }
  setOpen(!slot.hasAttribute("data-compact"));
  button.addEventListener("click", () => setOpen(slot.hasAttribute("data-compact")), {signal});
  for (const name of ["pointerover","focusin"]) slot.addEventListener(name, show, {signal});
  for (const name of ["pointerout","focusout"]) slot.addEventListener(name, leave, {signal});
  tip.addEventListener("pointerenter", () => clearTimeout(timer), {signal});
  tip.addEventListener("pointerleave", leave, {signal});
  slot.addEventListener("click", hide, {signal});
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (anchor) hide();
    else if (slot.contains(document.activeElement) && !slot.hasAttribute("data-compact")) {
      button.focus();
      setOpen(false);
    } else return;
    event.preventDefault();
  }, {signal});
  const observer = new ResizeObserver(place);
  observer.observe(slot);
  window.addEventListener("resize", place, {signal});
  document.addEventListener("scroll", hide, {capture:true,signal});
  return () => {events.abort();observer.disconnect();hide();tip.remove()};
}
