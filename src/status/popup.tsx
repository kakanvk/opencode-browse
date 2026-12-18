// The toolbar popup (popup.html, the button's `default_popup`): the connection on one line, then a switch to lend the
// current tab to agents or take it back (what a click on the button did before; the keyboard shortcut still does it in
// one step), and a switch for the virtual cursor. Before setup it points to the setup guide instead.
import { createEffect, createSignal, Show } from "solid-js"
import { render } from "solid-js/web"
import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { Switch } from "@opencode/ui/switch"
import { VIRTUAL_CURSOR_KEY, virtualCursor, type AgentRelayState } from "../shared/protocol"
import { CursorColors, CursorName, CursorPreview } from "./cursor-options"
import { applyColorScheme, Brand, createRelay, createStored } from "./ui"
import "./popup.css"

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
  const lent = () => entry() !== undefined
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
    relay.send({ type: "tab.toggle", tabId: id })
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
              <span class="popup-row-desc">{tabDetail(entry(), usablePage(tab()?.url))}</span>
            </div>
            <Switch
              hideLabel
              disabled={tab()?.id === undefined || (!lent() && !usablePage(tab()?.url))}
              checked={pending() ?? lent()}
              onChange={toggle}
            >
              Let agents use this tab
            </Switch>
          </div>
          <div class="popup-row">
            <div class="popup-row-text">
              <span class="popup-row-label">Show virtual cursor</span>
              <span class="popup-row-desc">Draws a cursor where agents click and a glow while they work. Sites can see it.</span>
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

      <p class="popup-hint">Shortcut: Alt+Shift+B lends this tab or takes it back.</p>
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

function tabDetail(entry: AgentRelayState["tabs"][number] | undefined, usable: boolean) {
  if (!entry) return usable ? "Lend it to agents; your sign-ins come with it." : "browse can't use this page."
  if (entry.status?.state === "waiting") return "An agent is waiting for you on this tab."
  if (entry.status?.state === "running") return "An agent is working on this tab."
  return "Agents can use this tab. Turn off to take it back."
}

applyColorScheme()
render(() => <Popup />, document.getElementById("root")!)
