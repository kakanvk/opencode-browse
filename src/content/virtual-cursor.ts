// The virtual cursor: an arrow drawn where an agent's mouse events land, with a ripple on each press, so the user can
// follow what an agent does in a tab. The background sends it every agent mouse event while the setting is on
// (src/background/virtual-cursor.ts), and hides it around screenshots.
//
// Like the handoff card it lives in the extension's isolated world, in a closed shadow root on a host element without
// an id, styled inline (no style sheets, so a strict CSP can't stop it), and it never takes a click: pointer-events are
// off on every element. Nothing is added to the page until the first event, and "cursor.clear" removes it all.

export type CursorMessage =
  | { action: "cursor.event"; kind: "move" | "down" | "up" | "wheel"; x: number; y: number }
  | { action: "cursor.hide" }
  | { action: "cursor.show" }
  | { action: "cursor.clear" }

/** The cursor fades out after this long without an event, and comes back with the next one. */
const IDLE_MS = 4000
/** A jump farther than this after a pause glides there, so a move without a path (human-like input off) can be seen. */
const GLIDE_PX = 40
/** A loud orange-red that stands out on light and dark pages alike, and a deep shade of it for the side face. */
const ACCENT = "#ff5a1f"
const ACCENT_DARK = "#b8270a"

let host: HTMLElement | undefined
let arrow: HTMLElement | undefined
let layer: HTMLElement | undefined
let last: { x: number; y: number; at: number } | undefined
let idle: ReturnType<typeof setTimeout> | undefined
let hidden = false
let pressed = false

const imp = (el: HTMLElement, props: Record<string, string>) => {
  for (const [key, value] of Object.entries(props)) el.style.setProperty(key, value, "important")
}

const SVG_NS = "http://www.w3.org/2000/svg"

/** The cursor's size on the page, in CSS pixels, and where its tip sits in it (the point that lands on x, y). */
const SIZE = 32
const TIP = { x: (16 / 100) * SIZE, y: (18 / 100) * SIZE }

const svgEl = (name: string, attrs: Record<string, string>) => {
  const el = document.createElementNS(SVG_NS, name)
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value)
  return el
}

/**
 * The pointer, built with DOM calls (no markup): a rounded, glossy arrowhead pointing up-left, in two shaded faces (a
 * lit top face and a darker side) split by a ridge from the tip, with a highlight along the top edge. Its gradient ids
 * live in the closed shadow root, so the page's own ids can't clash with them.
 */
function arrowSvg() {
  const svg = svgEl("svg", { width: String(SIZE), height: String(SIZE), viewBox: "0 0 100 100" })
  const defs = svgEl("defs", {})
  const gradient = (id: string, stops: [string, string][], x2 = "1", y2 = "1") => {
    const g = svgEl("linearGradient", { id, x1: "0", y1: "0", x2, y2 })
    for (const [offset, color] of stops) g.appendChild(svgEl("stop", { offset, "stop-color": color }))
    defs.appendChild(g)
  }
  gradient("browse-cursor-top", [["0", "#ff9a5a"], ["0.55", ACCENT], ["1", "#ff3d1f"]])
  gradient("browse-cursor-side", [["0", "#e8410f"], ["1", ACCENT_DARK]], "0.4", "1")
  svg.appendChild(defs)
  // The outline, round-joined so every corner is soft like a pebble: the body under both faces.
  const outline = "16,18 86,47 58,57 43,84"
  svg.appendChild(
    svgEl("polygon", { points: outline, fill: ACCENT_DARK, stroke: ACCENT_DARK, "stroke-width": "12", "stroke-linejoin": "round" }),
  )
  // The side face (tip, ridge end, bottom point) and the lit top face (tip, right point, ridge end).
  svg.appendChild(svgEl("polygon", { points: "16,18 58,57 43,84", fill: "url(#browse-cursor-side)", stroke: "url(#browse-cursor-side)", "stroke-width": "6", "stroke-linejoin": "round" }))
  svg.appendChild(svgEl("polygon", { points: "16,18 86,47 58,57", fill: "url(#browse-cursor-top)", stroke: "url(#browse-cursor-top)", "stroke-width": "6", "stroke-linejoin": "round" }))
  // The gloss: a thin light line along the top edge, and a glint at the right point.
  svg.appendChild(svgEl("path", { d: "M 20 16.5 L 80 42", stroke: "#ffffff", "stroke-opacity": "0.75", "stroke-width": "2.4", "stroke-linecap": "round", fill: "none" }))
  svg.appendChild(svgEl("circle", { cx: "84", cy: "46.5", r: "1.6", fill: "#ffffff", "fill-opacity": "0.9" }))
  return svg
}

function create() {
  const root = document.documentElement
  if (!root) return undefined
  const el = document.createElement("div")
  imp(el, {
    all: "initial",
    display: "block",
    position: "fixed",
    inset: "0",
    width: "100vw",
    height: "100vh",
    margin: "0",
    padding: "0",
    border: "0",
    background: "transparent",
    overflow: "hidden",
    "z-index": "2147483647",
    "pointer-events": "none",
    visibility: hidden ? "hidden" : "visible",
    opacity: "1",
    transform: "none",
    filter: "none",
    contain: "strict",
  })
  const shadow = el.attachShadow({ mode: "closed" })
  const ripples = document.createElement("div")
  imp(ripples, { position: "absolute", inset: "0", "pointer-events": "none" })
  const pointer = document.createElement("div")
  imp(pointer, {
    position: "absolute",
    left: "0",
    top: "0",
    width: `${SIZE}px`,
    height: `${SIZE}px`,
    "pointer-events": "none",
    "transform-origin": `${TIP.x}px ${TIP.y}px`,
    filter: "drop-shadow(0 2px 3px rgba(0, 0, 0, 0.35)) drop-shadow(0 0 6px rgba(255, 90, 31, 0.45))",
    transition: "transform 90ms linear, opacity 300ms ease",
    opacity: "0",
    "will-change": "transform",
  })
  pointer.appendChild(arrowSvg())
  shadow.append(ripples, pointer)
  root.appendChild(el)
  // In the top layer where the browser has it, so the cursor shows over the page's own modal dialogs too.
  try {
    el.setAttribute("popover", "manual")
    el.showPopover()
  } catch {
    // An older browser, or a document that refuses it: the fixed layer with the highest z-index still covers the page.
  }
  host = el
  arrow = pointer
  layer = ripples
  return pointer
}

function place(x: number, y: number, glide: boolean) {
  const fresh = !host?.isConnected
  const pointer = fresh ? create() : arrow
  if (!pointer) return
  imp(pointer, {
    transition: fresh ? "opacity 300ms ease" : glide ? "transform 380ms cubic-bezier(0.23, 1, 0.32, 1), opacity 300ms ease" : "transform 90ms linear, opacity 300ms ease",
    transform: `translate(${x - TIP.x}px, ${y - TIP.y}px) scale(${pressed ? 0.85 : 1})`,
    opacity: "1",
  })
}

function ripple(x: number, y: number) {
  if (!layer) return
  const ring = document.createElement("div")
  imp(ring, {
    position: "absolute",
    left: `${x - 14}px`,
    top: `${y - 14}px`,
    width: "28px",
    height: "28px",
    "border-radius": "50%",
    border: `2px solid ${ACCENT}`,
    background: "rgba(255, 90, 31, 0.18)",
    "pointer-events": "none",
    "box-sizing": "border-box",
  })
  layer.appendChild(ring)
  const done = () => ring.remove()
  try {
    ring.animate(
      [
        { transform: "scale(0.3)", opacity: 1 },
        { transform: "scale(1.6)", opacity: 0 },
      ],
      { duration: 520, easing: "cubic-bezier(0.23, 1, 0.32, 1)" },
    ).onfinish = done
  } catch {
    setTimeout(done, 520)
  }
  // A hidden tab never finishes the animation: make sure the ring goes anyway.
  setTimeout(done, 1500)
}

function fadeLater() {
  if (idle) clearTimeout(idle)
  idle = setTimeout(() => {
    if (arrow && !pressed) imp(arrow, { opacity: "0" })
  }, IDLE_MS)
}

function setHidden(next: boolean) {
  hidden = next
  if (host) imp(host, { visibility: next ? "hidden" : "visible" })
}

function clear() {
  if (idle) clearTimeout(idle)
  idle = undefined
  host?.remove()
  host = arrow = layer = undefined
  last = undefined
  pressed = false
}

export function handle(message: CursorMessage) {
  switch (message.action) {
    case "cursor.hide":
      return setHidden(true)
    case "cursor.show":
      return setHidden(false)
    case "cursor.clear":
      return clear()
    case "cursor.event": {
      const { kind, x, y } = message
      if (!Number.isFinite(x) || !Number.isFinite(y)) return
      const now = Date.now()
      const glide = last !== undefined && now - last.at > 120 && Math.hypot(x - last.x, y - last.y) > GLIDE_PX
      if (kind === "down") pressed = true
      if (kind === "up") pressed = false
      place(x, y, glide)
      if (kind === "down") ripple(x, y)
      last = { x, y, at: now }
      fadeLater()
    }
  }
}
