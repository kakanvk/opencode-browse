// The toolbar popup (popup.html, the button's `default_popup`): the connection on one line, then a switch to lend the
// current tab to agents or take it back (the keyboard shortcut does it in one step), with Continue while an agent waits
// for the user there and Stop agent while one works, and a switch for the virtual cursor. Before setup it points to the setup guide instead.
import { createEffect, createSignal, onCleanup, Show } from "solid-js"
import { render } from "solid-js/web"
import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { Switch } from "@opencode/ui/switch"
import { VIRTUAL_CURSOR_KEY, virtualCursor, type AgentRelayState } from "../shared/protocol"
import { CursorColors, CursorName, CursorPreview } from "./cursor-options"
import { applyColorScheme, Brand, createRelay, createStored } from "./ui"
import "./popup.css"

/** How long Stop agent waits for the relay to let the tab go before it can be clicked again. */
const STOP_TIMEOUT_MS = 8_000

/** Pages browse can't attach to (the browser's own pages, other extensions, the Web Store). */
const usablePage = (url: string | undefined) =>
  url === undefined || (/^(https?|file):/.test(url) && !/^https:\/\/chromewebstore\.google\.com\//.test(url))

function Popup() {
  const relay = createRelay()
  const state = relay.state
  const [cursor, setCursor] = createStored(VIRTUAL_CURSOR_KEY, virtualCursor)
  const [tab, setTab] = createSignal<chrome.tabs.Tab>()
  /** The switch's position while a toggle waits for the relay's answer. */
  const [pending, setPending] = createSignal<boolean>()

  void chrome.tabs.query({ active: true, currentWindow: true }).then(([active]) => setTab(active))

  const entry = () => {
    const id = tab()?.id
    return id === undefined ? undefined : state()?.tabs.find((item) => item.tabId === id)
  }
  const waiting = () => {
    const id = tab()?.id
    return id !== undefined && state()?.waiting.includes(id) === true
  }
  const running = () => entry()?.status?.state === "running"
  const lent = () => entry() !== undefined || waiting()
  /** Stop agent was clicked: waiting for the relay to let the tab go, or done. */
  const [stop, setStop] = createSignal<"stopping" | "stopped">()
  let stopTimer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => clearTimeout(stopTimer))
  createEffect(() => {
    if (stop() === "stopping" && !lent()) setStop("stopped")
    if (stop() === "stopped" && lent()) setStop(undefined)
  })
  // A new state from the relay settles the switch.
  createEffect(() => {
    state()
    setPending(undefined)
  })

  const ready = () => {
    const status = state()?.status
    return status !== "unpaired" && status !== "untrusted" && status !== "incompatible"
  }
  const toggle = (on: boolean) => {
    const id = tab()?.id
    if (id === undefined) return
    setPending(on)
    setStop(undefined)
    relay.send({ type: on ? "tab.toggle" : "tab.release", tabId: id })
  }
  const stopAgent = () => {
    const id = tab()?.id
    if (id === undefined) return
    setStop("stopping")
    clearTimeout(stopTimer)
    stopTimer = setTimeout(() => stop() === "stopping" && setStop(undefined), STOP_TIMEOUT_MS)
    relay.send({ type: "tab.release", tabId: id })
  }
  const continueHandoff = () => {
    const id = tab()?.id
    if (id !== undefined) relay.send({ type: "handoff.continue", tabId: id })
  }
  const openSettings = () => void chrome.runtime.openOptionsPage().then(() => window.close())
  const openSetup = () => {
    relay.send({ type: "onboarding.open" })
    window.close()
  }

  return (
    <main class="popup">
      <Brand
        end={
          <button class="popup-settings" type="button" title="Settings" aria-label="Open settings" onClick={openSettings}>
            <Icon name="settings-gear" />
          </button>
        }
      />

      <div class="popup-status" data-state={state()?.status ?? "connecting"} aria-live="polite">
        <span class="dot" aria-hidden="true" />
        <span>{statusText(state())}</span>
      </div>

      <Show
        when={ready()}
        fallback={
          <Button variant="contrast" onClick={openSetup}>
            Open the setup guide
          </Button>
        }
      >
        <div class="popup-list">
          <div class="popup-row">
            <div class="popup-row-text">
              <span class="popup-row-label">Let agents use this tab</span>
              <span class="popup-row-desc">{tabDetail({ lent: lent(), waiting: waiting(), running: running(), usable: usablePage(tab()?.url) })}</span>
            </div>
            <Switch
              hideLabel
              disabled={tab()?.id === undefined || stop() === "stopping" || (!lent() && !usablePage(tab()?.url))}
              checked={pending() ?? lent()}
              onChange={toggle}
            >
              Let agents use this tab
            </Switch>
          </div>
          <Show when={waiting()}>
            <div class="popup-row">
              <span class="popup-row-text popup-row-desc">{entry()?.status?.message ?? "Finish the step on the page, then continue."}</span>
              <Button variant="contrast" onClick={continueHandoff}>
                Continue
              </Button>
            </div>
          </Show>
          <Show when={(running() && !waiting()) || stop()}>
            <div class="popup-row">
              <span class="popup-row-text popup-row-desc" aria-live="polite">
                {stop() === "stopped" ? "Agent stopped. This tab is yours again." : "Stops what the agent is doing and gives you this tab back."}
              </span>
              <Show when={stop() !== "stopped"}>
                <Button variant="neutral" disabled={stop() === "stopping"} onClick={stopAgent}>
                  {stop() === "stopping" ? "Stopping…" : "Stop agent"}
                </Button>
              </Show>
            </div>
          </Show>
          <div class="popup-row">
            <div class="popup-row-text">
              <span class="popup-row-label">Show virtual cursor</span>
              <span class="popup-row-desc">Shows where agents click and type, and a glow while they work. Sites can see it.</span>
            </div>
            <Switch hideLabel checked={cursor() === "on"} onChange={(on) => setCursor(on ? "on" : "off")}>
              Show virtual cursor
            </Switch>
          </div>
          <Show when={cursor() === "on"}>
            <div class="popup-row popup-option">
              <span class="popup-row-label">Agent name</span>
              <CursorName />
            </div>
            <div class="popup-row popup-option">
              <span class="popup-row-label">Color</span>
              <CursorColors />
            </div>
          </Show>
        </div>
      </Show>

      <Show when={ready() && cursor() === "on"}>
        <CursorPreview />
      </Show>

      <p class="popup-hint">
        {waiting() ? "Shortcut: Alt+Shift+B continues." : "Shortcut: Alt+Shift+B lends this tab or takes it back."}
      </p>
    </main>
  )
}

function statusText(state: AgentRelayState | undefined) {
  if (state === undefined) return "Connecting to the relay…"
  switch (state.status) {
    case "connected":
      return state.relay.remote ? `Connected to ${state.relay.address}` : "Connected to the relay"
    case "connecting":
      return "Connecting to the relay…"
    case "conflict":
      return "Another browser is using the relay"
    case "incompatible":
      return "This extension and the relay don't match"
    case "unpaired":
      return "Not paired with the relay yet"
    case "untrusted":
      return "The relay didn't accept this browser"
    default:
      return "Waiting for an agent to start the relay"
  }
}

function tabDetail(tab: { lent: boolean; waiting: boolean; running: boolean; usable: boolean }) {
  if (!tab.lent) return tab.usable ? "Lend it to agents; your sign-ins come with it." : "browse can't use this page."
  if (tab.waiting) return "An agent is waiting for you. Turn off to take the tab back instead."
  if (tab.running) return "An agent is working on this tab. Turn off to take it back."
  return "Agents can use this tab. Turn off to take it back."
}

applyColorScheme()
render(() => <Popup />, document.getElementById("root")!)
