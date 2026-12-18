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
const ACCENT = "#d97757"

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

/** The arrow, built with DOM calls (no markup): a pointer in the accent colour with a white edge. */
function arrowSvg() {
  const svg = document.createElementNS(SVG_NS, "svg")
  svg.setAttribute("width", "22")
  svg.setAttribute("height", "26")
  svg.setAttribute("viewBox", "0 0 22 26")
  const path = document.createElementNS(SVG_NS, "path")
  path.setAttribute("d", "M2 2 L2 21 L7.2 16.4 L10.6 24 L14 22.5 L10.7 15 L18 15 Z")
  path.setAttribute("fill", ACCENT)
  path.setAttribute("stroke", "#ffffff")
  path.setAttribute("stroke-width", "1.6")
  path.setAttribute("stroke-linejoin", "round")
  svg.appendChild(path)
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
    width: "22px",
    height: "26px",
    "pointer-events": "none",
    "transform-origin": "2px 2px",
    filter: "drop-shadow(0 1px 2px rgba(0, 0, 0, 0.45))",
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
    transform: `translate(${x - 2}px, ${y - 2}px) scale(${pressed ? 0.85 : 1})`,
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
    background: "rgba(217, 119, 87, 0.18)",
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
