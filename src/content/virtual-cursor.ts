// The virtual cursor: an arrow drawn where an agent's mouse events land, with the agent's name in a badge beside it and
// a ripple on each press and moving dots in the badge while the agent types, so the user can follow what an agent does in a tab; and a soft inner shadow around the page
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

import { BADGE_GAP, BADGE_STYLE, DOT_STYLE, RIPPLE_SIZE, SIZE, TIP, arrowFilter, arrowSvg, badgePaint, ripplePaint, tint, type CursorShades } from "../shared/cursor-art"
import { CURSOR_COLORS, CURSOR_COLOR_KEY, CURSOR_LABEL_KEY, VIRTUAL_CURSOR_KEY, cursorColor, cursorLabel, virtualCursor } from "../shared/protocol"

export type CursorMessage =
  | { action: "cursor.event"; kind: "move" | "down" | "up" | "wheel"; x: number; y: number }
  | { action: "cursor.typing" }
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
/** The typing dots stay this long after the last key, so paced keys read as one stretch of typing. */
const TYPING_LINGER_MS = 900

/** The chosen color's shades: the arrow, the badge, the ripple and the inner shadow all take theirs from it. */
let color: CursorShades = CURSOR_COLORS[cursorColor(undefined)]

const imp = (el: HTMLElement | SVGElement, props: Record<string, string>) => {
  for (const [key, value] of Object.entries(props)) el.style.setProperty(key, value, "important")
}

type Parts = { host: HTMLElement; shade: HTMLElement; ripples: HTMLElement; mover: HTMLElement; arrow: HTMLElement; badge: HTMLElement; name: HTMLElement; dots: HTMLElement }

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
/** Set while the typing dots show; runs out after the last key. */
let typing: ReturnType<typeof setTimeout> | undefined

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
    visibility: hidden || recording ? "hidden" : "visible",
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
  })
  const name = document.createElement("span")
  const dots = document.createElement("span")
  badge.append(name, dots)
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
  parts = { host, shade, ripples, mover, arrow, badge, name, dots }
  paint()
  fillBadge()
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
  fillBadge()
  draw()
}

/** The badge's content: the name, if any, and the dots while the agent types. With neither there is no badge. */
function fillBadge() {
  if (!parts) return
  parts.name.textContent = label
  if (typing === undefined) parts.dots.replaceChildren()
  else if (!parts.dots.childElementCount) parts.dots.append(...typingDots())
  imp(parts.badge, { display: label || typing !== undefined ? "block" : "none" })
  badgeWidth = parts.badge.offsetWidth
}

function typingDots() {
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches
  return [0, 1, 2].map((index) => {
    const dot = document.createElement("span")
    imp(dot, DOT_STYLE)
    if (!still)
      dot.animate(
        [
          { transform: "translateY(1.5px)", opacity: 0.55 },
          { transform: "translateY(-2px)", opacity: 1 },
          { transform: "translateY(1.5px)", opacity: 0.55 },
        ],
        { duration: 800, delay: index * 130, iterations: Infinity, easing: "ease-in-out", fill: "backwards" },
      )
    return dot
  })
}

function stopTyping() {
  if (typing !== undefined) clearTimeout(typing)
  typing = undefined
  fillBadge()
  draw()
}

/**
 * The agent pressed a key or inserted text. The dots go in the badge beside the cursor, which is usually on the field
 * it just clicked; with no cursor showing (it focused the field without the mouse), the cursor appears at the field.
 */
function type() {
  if (!ensure()) return
  const started = typing === undefined
  if (typing !== undefined) clearTimeout(typing)
  typing = setTimeout(stopTyping, TYPING_LINGER_MS)
  if (started) fillBadge()
  if (!pos || !visible) {
    const at = focusPoint() ?? pos
    if (at) appear(at)
  } else if (started) draw()
}

/** Near the start of the focused field, inside the window; nothing when no field has the focus or it's out of view. */
function focusPoint() {
  const field = document.activeElement
  if (!field || field === document.body || field === document.documentElement) return undefined
  const box = field.getBoundingClientRect()
  if (!box.width || !box.height || box.bottom < 0 || box.right < 0 || box.top > innerHeight || box.left > innerWidth) return undefined
  return { x: Math.max(8, box.left + Math.min(24, box.width / 2)), y: Math.min(innerHeight - 8, Math.max(8, box.top + Math.min(24, box.height / 2))) }
}

/** Shows the cursor right at a point, no glide in from elsewhere. */
function appear(at: { x: number; y: number }) {
  if (frame !== undefined) cancelAnimationFrame(frame)
  frame = lastFrame = undefined
  pos = { ...at }
  target = { ...at }
  draw()
  showCursor(true)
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

/** Screenshots and recordings show only the page: nothing drawn here, at once and without a fade. */
function updateHidden() {
  if (parts) imp(parts.host, { visibility: hidden || recording ? "hidden" : "visible" })
}

function setHidden(next: boolean) {
  hidden = next
  updateHidden()
}

function clear() {
  if (idle) clearTimeout(idle)
  if (shadeTimer) clearTimeout(shadeTimer)
  if (frame !== undefined) cancelAnimationFrame(frame)
  if (typing !== undefined) clearTimeout(typing)
  idle = shadeTimer = frame = typing = undefined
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
 * handoff card has its own blue edge) doesn't, and a recorded tab shows neither it nor the cursor.
 */
export function presence(state: "attached" | "running" | "waiting" | undefined, isRecording = false) {
  const wasRunning = running
  running = state === "running"
  recording = isRecording
  updateHidden()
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
    case "cursor.typing":
      if (recording) return
      type()
      lastActive = Date.now()
      updateShade()
      return fadeLater()
    case "cursor.event": {
      if (recording) return
      const { kind, x, y } = message
      if (!Number.isFinite(x) || !Number.isFinite(y)) return
      const shown = ensure()
      if (!shown) return
      const now = Date.now()
      if (!pos || !visible) {
        // The first event, or after fading out.
        appear({ x, y })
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
