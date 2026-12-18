// The virtual cursor's name and color, shown while it's on: the same two controls in the toolbar popup and in Settings.
import { createResource, For, Show } from "solid-js"
import { TextInput } from "@opencode/ui/text-input"
import {
  CURSOR_COLORS,
  CURSOR_COLOR_KEY,
  CURSOR_LABEL_KEY,
  CURSOR_LABEL_MAX,
  DEFAULT_CURSOR_LABEL,
  cursorColor,
  cursorLabel,
  type CursorColor,
} from "../shared/protocol"
import { createStored } from "./ui"
import "./cursor-options.css"

/**
 * Saves on every key, as the popup can close without the field losing focus. So the field takes the stored name once
 * and then keeps its own text: following the store would put back an older name while someone types fast.
 */
export function CursorName() {
  const [initial] = createResource(async () => ({
    name: cursorLabel((await chrome.storage.local.get(CURSOR_LABEL_KEY))[CURSOR_LABEL_KEY]),
  }))
  return (
    <Show when={initial()}>
      {(stored) => (
        <TextInput
          value={stored().name}
          onInput={(event) => void chrome.storage.local.set({ [CURSOR_LABEL_KEY]: cursorLabel(event.currentTarget.value) })}
          maxlength={CURSOR_LABEL_MAX}
          placeholder={DEFAULT_CURSOR_LABEL}
          aria-label="Agent name on the cursor"
          autocomplete="off"
          spellcheck={false}
        />
      )}
    </Show>
  )
}

export function CursorColors() {
  const [color, setColor] = createStored(CURSOR_COLOR_KEY, cursorColor)
  return (
    <div class="cursor-colors" role="radiogroup" aria-label="Cursor color">
      <For each={Object.keys(CURSOR_COLORS) as CursorColor[]}>
        {(name) => (
          <input
            type="radio"
            name="cursor-color"
            style={{ "--swatch": CURSOR_COLORS[name].accent }}
            title={CURSOR_COLORS[name].label}
            aria-label={CURSOR_COLORS[name].label}
            checked={color() === name}
            onChange={() => setColor(name)}
          />
        )}
      </For>
    </div>
  )
}
