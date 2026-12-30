// How the virtual cursor looks: its arrow, name badge and ripple in a chosen color. The page layer
// (src/content/virtual-cursor.ts) and the popup's and Settings' preview (src/status/cursor-options.tsx) both draw with this, so the
// preview is always what shows on a page.
import type { CURSOR_COLORS } from "./protocol"

export type CursorShades = (typeof CURSOR_COLORS)[keyof typeof CURSOR_COLORS]

const SVG_NS = "http://www.w3.org/2000/svg"

/** The accent, see-through. */
export const tint = (color: CursorShades, alpha: number) =>
  `rgba(${[1, 3, 5].map((at) => parseInt(color.accent.slice(at, at + 2), 16)).join(", ")}, ${alpha})`

/** The cursor's size on the page, in CSS pixels, and where its tip sits in it (the point that lands on x, y). */
export const SIZE = 32
/** Between the arrow and the name badge. */
export const BADGE_GAP = 5
export const TIP = { x: (16 / 100) * SIZE, y: (18 / 100) * SIZE }

const svgEl = (name: string, attrs: Record<string, string>) => {
  const el = document.createElementNS(SVG_NS, name)
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value)
  return el
}

/**
 * The pointer, built with DOM calls (no markup): a rounded, glossy arrowhead pointing up-left, in two shaded faces (a
 * lit top face and a darker side) split by a ridge from the tip, with a highlight along the top edge. Its gradient ids
 * live in the page layer's closed shadow root, so the page's own ids can't clash with them.
 */
export function arrowSvg(color: CursorShades) {
  const svg = svgEl("svg", { width: String(SIZE), height: String(SIZE), viewBox: "0 0 100 100" })
  const defs = svgEl("defs", {})
  const gradient = (id: string, stops: [string, string][], x2 = "1", y2 = "1") => {
    const g = svgEl("linearGradient", { id, x1: "0", y1: "0", x2, y2 })
    for (const [offset, color] of stops) g.appendChild(svgEl("stop", { offset, "stop-color": color }))
    defs.appendChild(g)
  }
  gradient("browse-cursor-top", [["0", color.light], ["0.55", color.accent], ["1", color.end]])
  gradient("browse-cursor-side", [["0", color.side], ["1", color.dark]], "0.4", "1")
  svg.appendChild(defs)
  // The outline, round-joined so every corner is soft like a pebble: the body under both faces.
  const outline = "16,18 86,47 58,57 43,84"
  // A white rim around the whole arrow, so it reads against busy pages (photos, video, dense UI).
  svg.appendChild(svgEl("polygon", { points: outline, fill: "#ffffff", stroke: "#ffffff", "stroke-width": "20", "stroke-linejoin": "round" }))
  svg.appendChild(
    svgEl("polygon", { points: outline, fill: color.dark, stroke: color.dark, "stroke-width": "12", "stroke-linejoin": "round" }),
  )
  // The side face (tip, ridge end, bottom point) and the lit top face (tip, right point, ridge end).
  svg.appendChild(svgEl("polygon", { points: "16,18 58,57 43,84", fill: "url(#browse-cursor-side)", stroke: "url(#browse-cursor-side)", "stroke-width": "6", "stroke-linejoin": "round" }))
  svg.appendChild(svgEl("polygon", { points: "16,18 86,47 58,57", fill: "url(#browse-cursor-top)", stroke: "url(#browse-cursor-top)", "stroke-width": "6", "stroke-linejoin": "round" }))
  // The gloss: a thin light line along the top edge, and a glint at the right point.
  svg.appendChild(svgEl("path", { d: "M 20 16.5 L 80 42", stroke: "#ffffff", "stroke-opacity": "0.75", "stroke-width": "2.4", "stroke-linecap": "round", fill: "none" }))
  svg.appendChild(svgEl("circle", { cx: "84", cy: "46.5", r: "1.6", fill: "#ffffff", "fill-opacity": "0.9" }))
  return svg
}

/** A dark contact shadow for depth, then a wide glow so the arrow stands out on any background. */
export const arrowFilter = (color: CursorShades) =>
  `drop-shadow(0 1px 2px rgba(0, 0, 0, 0.5)) drop-shadow(0 0 6px ${tint(color, 0.9)}) drop-shadow(0 0 14px ${tint(color, 0.6)})`

/** The name badge, level with the arrow; white text in a pill. */
export const BADGE_STYLE = {
  top: "5px",
  padding: "3px 10px",
  "border-radius": "999px",
  color: "#ffffff",
  "font-family": "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  "font-size": "12px",
  "font-weight": "600",
  "line-height": "16px",
  "letter-spacing": "0.1px",
  "white-space": "nowrap",
}

/** The typing dots after the name: in the badge's own white, so they go with every color. */
export const DOT_STYLE = {
  display: "inline-block",
  width: "4px",
  height: "4px",
  "margin-left": "3px",
  "border-radius": "50%",
  background: "#ffffff",
  "vertical-align": "middle",
}

export const badgePaint = (color: CursorShades) => ({
  background: `linear-gradient(180deg, color-mix(in srgb, ${color.accent} 60%, ${color.light}), ${color.accent})`,
  "box-shadow": `0 0 0 1.5px #ffffff, 0 2px 6px rgba(0, 0, 0, 0.35), 0 0 12px ${tint(color, 0.7)}`,
})

export const RIPPLE_SIZE = 28
export const ripplePaint = (color: CursorShades) => ({
  width: `${RIPPLE_SIZE}px`,
  height: `${RIPPLE_SIZE}px`,
  "box-sizing": "border-box" as const,
  "border-radius": "50%",
  border: `2px solid ${color.accent}`,
  background: tint(color, 0.18),
})
