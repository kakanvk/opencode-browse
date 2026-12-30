export * as VirtualCursor from "./virtual-cursor"

import { VIRTUAL_CURSOR_KEY, virtualCursor } from "../shared/protocol"
import { DebuggerHub } from "./debugger-hub"
import { PageScripts } from "./page-scripts"

// The virtual cursor (off by default): with it on, the page-status script draws a cursor where an agent's mouse events
// land, moving dots while it types, and a glow around the page while the agent works in it, so the user can follow what
// the agent does. Every agent mouse and key event already passes through this worker as a CDP `Input.*` command
// (agent-relay/debugger.ts), the mouse in the top frame's CSS pixels, so the cursor needs nothing from the relay. The
// page script hears only that the agent types, never what. Screenshots hide it all first, so the model never sees a
// cursor or a glow that isn't the page's, and a recorded tab doesn't draw it.

const MOUSE = "Input.dispatchMouseEvent"
const KEY = "Input.dispatchKeyEvent"
const INSERT_TEXT = "Input.insertText"
const SCREENSHOT = "Page.captureScreenshot"
/** How long a screenshot waits for the page to hide the cursor before it goes ahead anyway. */
const HIDE_TIMEOUT_MS = 250

export type CursorEvent = "move" | "down" | "up" | "wheel"
const KINDS: Record<string, CursorEvent> = {
  mouseMoved: "move",
  mousePressed: "down",
  mouseReleased: "up",
  mouseWheel: "wheel",
}

let enabled = false
/** Tabs whose page was sent a cursor event, so turning the setting off clears them. */
const drawn = new Set<number>()
/** Tabs being recorded: a recording shows only the page. */
const recorded = new Set<number>()

void chrome.storage.local.get(VIRTUAL_CURSOR_KEY).then((stored) => {
  enabled = virtualCursor(stored[VIRTUAL_CURSOR_KEY]) === "on"
})
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !(VIRTUAL_CURSOR_KEY in changes)) return
  enabled = virtualCursor(changes[VIRTUAL_CURSOR_KEY]?.newValue) === "on"
  if (!enabled) clearAll()
})
chrome.tabs.onRemoved.addListener((tabId) => {
  drawn.delete(tabId)
  recorded.delete(tabId)
})

/** The relay's page status says whether the tab is recorded (the page script hides what it already drew). */
export function setRecording(tabId: number, on: boolean) {
  if (on) recorded.add(tabId)
  else recorded.delete(tabId)
}

/** Whether the virtual cursor setting is on (for tests and diagnostics). */
export const isEnabled = () => enabled

function number(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

/**
 * Called for every CDP command the relay sends to a tab, before it goes to Chrome. Mouse events and typing are passed to the page
 * without waiting; with the setting on, a screenshot returns a promise that settles once the page hid the cursor and the
 * glow (or after a short timeout). Every other command returns nothing, so it goes to Chrome without waiting a tick.
 */
export function beforeCommand(tabId: number, method: string, params: Record<string, unknown> | undefined): Promise<unknown> | undefined {
  if (method === MOUSE) {
    if (!enabled || recorded.has(tabId)) return
    const kind = KINDS[String(params?.type)]
    const x = number(params?.x)
    const y = number(params?.y)
    if (!kind || x === undefined || y === undefined) return
    drawn.add(tabId)
    void PageScripts.send(tabId, { action: "cursor.event", kind, x, y }).catch(() => undefined)
    return
  }
  if (method === INSERT_TEXT || (method === KEY && params?.type !== "keyUp")) {
    if (!enabled || recorded.has(tabId)) return
    drawn.add(tabId)
    void PageScripts.send(tabId, { action: "cursor.typing" }).catch(() => undefined)
    return
  }
  // Not only tabs with a cursor: the glow shows in any tab an agent works in.
  if (method !== SCREENSHOT || !enabled) return
  return Promise.race([
    chrome.tabs.sendMessage(tabId, { action: "cursor.hide" }).catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, HIDE_TIMEOUT_MS)),
  ])
}

/** Called once the command settled (either way): a screenshot shows the cursor again. */
export function afterCommand(tabId: number, method: string) {
  if (method !== SCREENSHOT || !enabled) return
  void chrome.tabs.sendMessage(tabId, { action: "cursor.show" }).catch(() => undefined)
}

/** Agents no longer drive the tab (the user took it back, or it closed): its cursor and glow go. */
export function release(tabId: number) {
  drawn.delete(tabId)
  recorded.delete(tabId)
  if (enabled) void chrome.tabs.sendMessage(tabId, { action: "cursor.clear" }).catch(() => undefined)
}

/** Clears every agent tab: the setting went off, or the relay is gone and can't say that its agents stopped. */
export function clearAll() {
  const tabs = new Set([...drawn, ...DebuggerHub.attachedTabs()])
  drawn.clear()
  for (const tabId of tabs) void chrome.tabs.sendMessage(tabId, { action: "cursor.clear" }).catch(() => undefined)
}
