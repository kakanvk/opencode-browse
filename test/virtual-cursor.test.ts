import { beforeEach, describe, expect, test } from "bun:test"
import { installChrome, settle } from "./chrome-stub"

const stub = installChrome()
const messages: { tabId: number; message: { action: string } & Record<string, unknown> }[] = []
;(stub.chrome.tabs as unknown as { sendMessage: (tabId: number, message: never) => Promise<unknown> }).sendMessage = async (
  tabId,
  message,
) => {
  messages.push({ tabId, message })
  return { ok: true }
}
const { VirtualCursor } = await import("../src/background/virtual-cursor")
const { CURSOR_COLORS, DEFAULT_CURSOR_LABEL, cursorColor, cursorLabel } = await import("../src/shared/protocol")
const tab = (await stub.chrome.windows.create({ url: "https://shop.example/" })).tabs[0]!.id!

const mouse = (type: string, x = 120, y = 80) => VirtualCursor.beforeCommand(tab, "Input.dispatchMouseEvent", { type, x, y })

beforeEach(async () => {
  await stub.chrome.storage.local.set({ virtualCursor: "off" })
  await settle()
  messages.length = 0
})

describe("VirtualCursor", () => {
  test("off by default: mouse events add nothing to the page", async () => {
    await stub.chrome.storage.local.remove("virtualCursor")
    await settle()
    expect(mouse("mousePressed")).toBeUndefined()
    await settle()
    expect(VirtualCursor.isEnabled()).toBe(false)
    expect(messages).toEqual([])
  })

  test("on: each mouse event reaches the page without holding up the command", async () => {
    await stub.chrome.storage.local.set({ virtualCursor: "on" })
    await settle()
    expect(mouse("mouseMoved", 10, 20)).toBeUndefined()
    expect(mouse("mousePressed", 10, 20)).toBeUndefined()
    expect(mouse("mouseReleased", 10, 20)).toBeUndefined()
    await settle()
    expect(messages.map((entry) => entry.message)).toEqual([
      { action: "cursor.event", kind: "move", x: 10, y: 20 },
      { action: "cursor.event", kind: "down", x: 10, y: 20 },
      { action: "cursor.event", kind: "up", x: 10, y: 20 },
    ])
  })

  test("typing reaches the page as one signal per key press, without what was typed", async () => {
    await stub.chrome.storage.local.set({ virtualCursor: "on" })
    await settle()
    expect(VirtualCursor.beforeCommand(tab, "Input.dispatchKeyEvent", { type: "keyDown", key: "s", text: "s" })).toBeUndefined()
    expect(VirtualCursor.beforeCommand(tab, "Input.dispatchKeyEvent", { type: "keyUp", key: "s" })).toBeUndefined()
    expect(VirtualCursor.beforeCommand(tab, "Input.insertText", { text: "secret" })).toBeUndefined()
    await settle()
    expect(messages).toEqual([
      { tabId: tab, message: { action: "cursor.typing" } },
      { tabId: tab, message: { action: "cursor.typing" } },
    ])
  })

  test("off: typing adds nothing to the page", async () => {
    VirtualCursor.beforeCommand(tab, "Input.insertText", { text: "hello" })
    await settle()
    expect(messages).toEqual([])
  })

  test("a recorded tab draws nothing until the recording ends", async () => {
    await stub.chrome.storage.local.set({ virtualCursor: "on" })
    await settle()
    VirtualCursor.setRecording(tab, true)
    mouse("mousePressed")
    VirtualCursor.beforeCommand(tab, "Input.insertText", { text: "hello" })
    await settle()
    expect(messages).toEqual([])
    VirtualCursor.setRecording(tab, false)
    mouse("mouseMoved")
    await settle()
    expect(messages).toHaveLength(1)
  })

  test("a screenshot hides the cursor first and shows it again after; other commands never wait", async () => {
    await stub.chrome.storage.local.set({ virtualCursor: "on" })
    await settle()
    mouse("mouseMoved")
    await settle()
    messages.length = 0
    expect(VirtualCursor.beforeCommand(tab, "Runtime.evaluate", {})).toBeUndefined()
    await VirtualCursor.beforeCommand(tab, "Page.captureScreenshot", {})
    expect(messages.map((entry) => entry.message.action)).toEqual(["cursor.hide"])
    VirtualCursor.afterCommand(tab, "Page.captureScreenshot")
    await settle()
    expect(messages.map((entry) => entry.message.action)).toEqual(["cursor.hide", "cursor.show"])
  })

  test("turning it off clears the cursor from pages that drew one", async () => {
    await stub.chrome.storage.local.set({ virtualCursor: "on" })
    await settle()
    mouse("mouseMoved")
    await settle()
    messages.length = 0
    await stub.chrome.storage.local.set({ virtualCursor: "off" })
    await settle()
    expect(messages).toContainEqual({ tabId: tab, message: { action: "cursor.clear" } })
  })

  test("a screenshot hides the glow in a tab that never had a mouse event", async () => {
    await stub.chrome.storage.local.set({ virtualCursor: "on" })
    await settle()
    messages.length = 0
    await VirtualCursor.beforeCommand(tab + 1, "Page.captureScreenshot", {})
    VirtualCursor.afterCommand(tab + 1, "Page.captureScreenshot")
    await settle()
    expect(messages.map((entry) => entry.message.action)).toEqual(["cursor.hide", "cursor.show"])
  })

  test("a tab agents no longer drive is cleared", async () => {
    await stub.chrome.storage.local.set({ virtualCursor: "on" })
    await settle()
    messages.length = 0
    VirtualCursor.release(tab)
    await settle()
    expect(messages).toEqual([{ tabId: tab, message: { action: "cursor.clear" } }])
  })
})

describe("cursor color", () => {
  test("unknown or unset is orange; every offered color is kept and is a full hex", () => {
    for (const value of [undefined, "", "toString", 3]) expect(cursorColor(value)).toBe("orange")
    for (const [name, shades] of Object.entries(CURSOR_COLORS)) {
      expect(cursorColor(name) as string).toBe(name)
      expect(shades.accent).toMatch(/^#[0-9a-f]{6}$/)
    }
  })
})

describe("cursor label", () => {
  test("unset is the default, empty hides the badge, long names are cut", () => {
    expect(cursorLabel(undefined)).toBe(DEFAULT_CURSOR_LABEL)
    expect(cursorLabel("   ")).toBe("")
    expect(cursorLabel("  Trợ lý  ")).toBe("Trợ lý")
    expect(cursorLabel("x".repeat(60))).toHaveLength(32)
  })
})
