// The virtual cursor: an arrow drawn where an agent's mouse events land, with the agent's name in a badge beside it and
// a ripple on each press, so the user can follow what an agent does in a tab; and a soft inner shadow around the page
// while an agent is working in it. The background sends it every agent mouse event while the setting is on
// (src/background/virtual-cursor.ts) and hides it around screenshots; the page status (running, waiting) comes from
// page-status.ts.
//
// Like the handoff card it lives in the extension's isolated world, in a closed shadow root on a host element without
// an id, styled inline (no style sheets, so a strict CSP can't stop it), and it never takes a click: pointer-events are
// off on every element. With the setting off nothing is added to the page, and "cursor.clear" removes it all.
//
// Smoothness: mouse events reach the page in uneven bursts (relay, WebSocket, worker, tab message), so the cursor
// doesn't jump to each one. It chases the latest point on every animation frame, closing a fixed share of the gap per
// millisecond (exponential smoothing), which turns bursty input into an even glide whatever the event rate.

import { BADGE_GAP, BADGE_STYLE, RIPPLE_SIZE, SIZE, TIP, arrowFilter, arrowSvg, badgePaint, ripplePaint, tint, type CursorShades } from "../shared/cursor-art"
import { CURSOR_COLORS, CURSOR_COLOR_KEY, CURSOR_LABEL_KEY, VIRTUAL_CURSOR_KEY, cursorColor, cursorLabel, virtualCursor } from "../shared/protocol"

export type CursorMessage =
  | { action: "cursor.event"; kind: "move" | "down" | "up" | "wheel"; x: number; y: number }
  | { action: "cursor.hide" }
  | { action: "cursor.show" }
  | { action: "cursor.clear" }

/** The cursor fades out after this long without an event, and comes back with the next one. */
const IDLE_MS = 4000
/** A jump farther than this after a pause glides there more slowly, so a move without a path can be followed. */
const GLIDE_PX = 40
/** How fast the cursor closes the gap to the latest point: the time constant of the smoothing, in ms. */
const FOLLOW_MS = 28
const GLIDE_MS = 90
/** The inner shadow stays this long after the agent's last action, so it doesn't flicker between tool calls. */
const PRESENCE_LINGER_MS = 1500

/** The chosen color's shades: the arrow, the badge, the ripple and the inner shadow all take theirs from it. */
let color: CursorShades = CURSOR_COLORS[cursorColor(undefined)]

const imp = (el: HTMLElement | SVGElement, props: Record<string, string>) => {
  for (const [key, value] of Object.entries(props)) el.style.setProperty(key, value, "important")
}

type Parts = { host: HTMLElement; shade: HTMLElement; ripples: HTMLElement; mover: HTMLElement; arrow: HTMLElement; badge: HTMLElement }

let parts: Parts | undefined
/** Read once per name, not per frame: reading a size makes the page lay out. */
let badgeWidth = 0
let enabled = false
let label = cursorLabel(undefined)
let hidden = false
let pressed = false
let visible = false
/** Where the cursor is drawn, and where it's heading. */
let pos: { x: number; y: number } | undefined
let target: { x: number; y: number } | undefined
let follow = FOLLOW_MS
let frame: number | undefined
let lastFrame: number | undefined
let lastEvent = 0
let idle: ReturnType<typeof setTimeout> | undefined
/** The agent is working in the tab (the page status says running), and when it last did something. */
let running = false
let lastActive = 0
let shadeTimer: ReturnType<typeof setTimeout> | undefined
let recording = false

void chrome.storage.local.get([VIRTUAL_CURSOR_KEY, CURSOR_LABEL_KEY, CURSOR_COLOR_KEY]).then((stored) => {
  enabled = virtualCursor(stored[VIRTUAL_CURSOR_KEY]) === "on"
  setLabel(cursorLabel(stored[CURSOR_LABEL_KEY]))
  setColor(stored[CURSOR_COLOR_KEY])
  updateShade()
})
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return
  if (CURSOR_LABEL_KEY in changes) setLabel(cursorLabel(changes[CURSOR_LABEL_KEY]?.newValue))
  if (CURSOR_COLOR_KEY in changes) setColor(changes[CURSOR_COLOR_KEY]?.newValue)
  if (VIRTUAL_CURSOR_KEY in changes) {
    enabled = virtualCursor(changes[VIRTUAL_CURSOR_KEY]?.newValue) === "on"
    if (!enabled) clear()
    else updateShade()
  }
})

function create(): Parts | undefined {
  const root = document.documentElement
  if (!root) return undefined
  const host = document.createElement("div")
  imp(host, {
    all: "initial",
    display: "block",
    position: "fixed",
    inset: "0",
    // Not 100vw: that runs under the page's scrollbar, which would cover the inner shadow's right edge.
    width: "auto",
    height: "auto",
    "max-width": "none",
    "max-height": "none",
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
  const shadow = host.attachShadow({ mode: "closed" })
  // The inner shadow: a glow in from every edge of the window while the agent works.
  const shade = document.createElement("div")
  imp(shade, {
    position: "absolute",
    inset: "0",
    "pointer-events": "none",
    opacity: "0",
    transition: "opacity 400ms ease",
  })
  const ripples = document.createElement("div")
  imp(ripples, { position: "absolute", inset: "0", "pointer-events": "none" })
  // The mover carries the arrow and the badge together; only the arrow shrinks on a press.
  const mover = document.createElement("div")
  imp(mover, {
    position: "absolute",
    left: "0",
    top: "0",
    "pointer-events": "none",
    opacity: "0",
    transition: "opacity 300ms ease",
    "will-change": "transform",
  })
  const arrow = document.createElement("div")
  imp(arrow, {
    position: "absolute",
    left: "0",
    top: "0",
    width: `${SIZE}px`,
    height: `${SIZE}px`,
    "transform-origin": `${TIP.x}px ${TIP.y}px`,
    transition: "transform 120ms ease",
  })
  // The agent's name: a pill right of the arrow (draw() places it), white text on the accent colour.
  const badge = document.createElement("div")
  imp(badge, {
    position: "absolute",
    left: "0",
    ...BADGE_STYLE,
    display: label ? "block" : "none",
  })
  badge.textContent = label
  mover.append(arrow, badge)
  shadow.append(shade, ripples, mover)
  root.appendChild(host)
  // In the top layer where the browser has it, so the cursor shows over the page's own modal dialogs too.
  try {
    host.setAttribute("popover", "manual")
    host.showPopover()
  } catch {
    // An older browser, or a document that refuses it: the fixed layer with the highest z-index still covers the page.
  }
  parts = { host, shade, ripples, mover, arrow, badge }
  paint()
  badgeWidth = badge.offsetWidth
  return parts
}

/** The parts, created on first use or again if the page removed them. */
function ensure() {
  if (parts?.host.isConnected) return parts
  parts?.host.remove()
  parts = undefined
  pos = undefined
  return create()
}

function setColor(stored: unknown) {
  color = CURSOR_COLORS[cursorColor(stored)]
  paint()
}

/** Puts the chosen color on everything drawn. */
function paint() {
  if (!parts) return
  imp(parts.shade, {
    "box-shadow": `inset 0 0 0 2px ${tint(color, 0.55)}, inset 0 0 28px 4px ${tint(color, 0.35)}, inset 0 0 120px 10px ${tint(color, 0.18)}`,
  })
  imp(parts.arrow, { filter: arrowFilter(color) })
  parts.arrow.replaceChildren(arrowSvg(color))
  imp(parts.badge, badgePaint(color))
}

function setLabel(next: string) {
  label = next
  if (!parts) return
  parts.badge.textContent = next
  imp(parts.badge, { display: next ? "block" : "none" })
  badgeWidth = parts.badge.offsetWidth
  draw()
}

function draw() {
  if (!parts || !pos) return
  // The page without its scrollbar; read before anything is written, so it costs no extra layout.
  const width = parts.host.clientWidth
  imp(parts.mover, { transform: `translate3d(${pos.x - TIP.x}px, ${pos.y - TIP.y}px, 0)` })
  // Right of the arrow, or left of it where the window ends.
  const flip = pos.x - TIP.x + SIZE + BADGE_GAP + badgeWidth > width
  imp(parts.badge, { transform: `translateX(${flip ? -badgeWidth - BADGE_GAP : SIZE + BADGE_GAP}px)` })
}

function tick(now: number) {
  frame = undefined
  if (!pos || !target) return
  const dt = Math.min(64, now - (lastFrame ?? now - 16))
  lastFrame = now
  const share = 1 - Math.exp(-dt / follow)
  pos = { x: pos.x + (target.x - pos.x) * share, y: pos.y + (target.y - pos.y) * share }
  if (Math.hypot(target.x - pos.x, target.y - pos.y) < 0.25) {
    pos = { ...target }
    follow = FOLLOW_MS
    draw()
    lastFrame = undefined
    return
  }
  draw()
  frame = requestAnimationFrame(tick)
}

function chase() {
  if (frame === undefined) frame = requestAnimationFrame(tick)
}

function ripple(x: number, y: number) {
  if (!parts) return
  const ring = document.createElement("div")
  imp(ring, {
    position: "absolute",
    left: `${x - RIPPLE_SIZE / 2}px`,
    top: `${y - RIPPLE_SIZE / 2}px`,
    ...ripplePaint(color),
    "pointer-events": "none",
  })
  parts.ripples.appendChild(ring)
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

function showCursor(on: boolean) {
  visible = on
  if (parts) imp(parts.mover, { opacity: on ? "1" : "0" })
}

function fadeLater() {
  if (idle) clearTimeout(idle)
  idle = setTimeout(() => {
    if (!pressed) showCursor(false)
  }, IDLE_MS)
}

/** Shows the inner shadow while the agent runs or just acted, and fades it a little after. */
function updateShade() {
  if (shadeTimer) clearTimeout(shadeTimer)
  shadeTimer = undefined
  const since = Date.now() - lastActive
  const on = enabled && !recording && (running || since < PRESENCE_LINGER_MS)
  if (on) {
    const shown = ensure()
    if (shown) imp(shown.shade, { opacity: "1" })
    if (!running) shadeTimer = setTimeout(updateShade, PRESENCE_LINGER_MS - since + 20)
  } else if (parts) {
    imp(parts.shade, { opacity: "0" })
  }
}

function setHidden(next: boolean) {
  hidden = next
  if (parts) imp(parts.host, { visibility: next ? "hidden" : "visible" })
}

function clear() {
  if (idle) clearTimeout(idle)
  if (shadeTimer) clearTimeout(shadeTimer)
  if (frame !== undefined) cancelAnimationFrame(frame)
  idle = shadeTimer = frame = undefined
  parts?.host.remove()
  parts = undefined
  pos = target = lastFrame = undefined
  pressed = visible = hidden = false
}

/** Agents no longer drive the tab, and no status may follow to say so: forget that one was working, too. */
function release() {
  running = false
  lastActive = 0
  clear()
}

/**
 * The page status from page-status.ts: an agent running in the tab shows the inner shadow; waiting for the user (the
 * handoff card has its own blue edge) or a recorded tab doesn't.
 */
export function presence(state: "attached" | "running" | "waiting" | undefined, isRecording = false) {
  const wasRunning = running
  running = state === "running"
  recording = isRecording
  if (wasRunning && !running) lastActive = Date.now()
  if (state === "waiting") lastActive = 0
  updateShade()
}

export function handle(message: CursorMessage) {
  switch (message.action) {
    case "cursor.hide":
      return setHidden(true)
    case "cursor.show":
      return setHidden(false)
    case "cursor.clear":
      return release()
    case "cursor.event": {
      const { kind, x, y } = message
      if (!Number.isFinite(x) || !Number.isFinite(y)) return
      const shown = ensure()
      if (!shown) return
      const now = Date.now()
      if (!pos || !visible) {
        // Appearing (first event, or after fading out): start right at the point, no glide in from elsewhere.
        if (frame !== undefined) cancelAnimationFrame(frame)
        frame = lastFrame = undefined
        pos = { x, y }
        target = { x, y }
        draw()
        showCursor(true)
      } else {
        const far = Math.hypot(x - (target?.x ?? x), y - (target?.y ?? y)) > GLIDE_PX
        follow = far && now - lastEvent > 120 ? GLIDE_MS : FOLLOW_MS
        target = { x, y }
        chase()
      }
      if (kind === "down") {
        pressed = true
        imp(shown.arrow, { transform: "scale(0.85)" })
        ripple(x, y)
      }
      if (kind === "up") {
        pressed = false
        imp(shown.arrow, { transform: "scale(1)" })
      }
      lastEvent = now
      lastActive = now
      updateShade()
      fadeLater()
    }
  }
}
