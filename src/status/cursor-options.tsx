// The virtual cursor's name and color, shown while it's on: the same two controls in the toolbar popup and in Settings,
// and a live preview of them under the two.
import { createResource, For, onCleanup, onMount, Show } from "solid-js"
import { TextInput } from "@opencode/ui/text-input"
import { BADGE_GAP, BADGE_STYLE, RIPPLE_SIZE, SIZE, TIP, arrowFilter, arrowSvg, badgePaint, ripplePaint, tint } from "../shared/cursor-art"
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

/**
 * The cursor as pages show it, with the chosen name and color, moving and clicking in a small window of its own. The
 * motion is CSS (transforms only, so it stays smooth while the popup works): x and y ease apart, which bends the path.
 */
export function CursorPreview() {
  const [label] = createStored(CURSOR_LABEL_KEY, cursorLabel)
  const [color] = createStored(CURSOR_COLOR_KEY, cursorColor)
  const shades = () => CURSOR_COLORS[color()]
  let stage!: HTMLDivElement
  let mover!: HTMLDivElement
  // How far right the cursor can go with its name still in view; the name and the settings page's width both change it.
  onMount(() => {
    const sizes = new ResizeObserver(() =>
      stage.style.setProperty("--travel", `${Math.max(0, stage.clientWidth - mover.offsetWidth - 40)}px`),
    )
    sizes.observe(stage)
    sizes.observe(mover)
    onCleanup(() => sizes.disconnect())
  })
  return (
    <div
      class="cursor-preview"
      role="img"
      aria-label={`Preview: ${CURSOR_COLORS[color()].label} cursor${label() ? ` named ${label()}` : ""}`}
      ref={stage}
      style={{ "box-shadow": `inset 0 0 0 1.5px ${tint(shades(), 0.55)}, inset 0 0 22px 2px ${tint(shades(), 0.35)}` }}
    >
      <div class="cursor-preview-x">
        <div class="cursor-preview-y" ref={mover}>
          <div
            class="cursor-preview-ripple"
            style={{ ...ripplePaint(shades()), left: `${TIP.x - RIPPLE_SIZE / 2}px`, top: `${TIP.y - RIPPLE_SIZE / 2}px` }}
          />
          <div
            class="cursor-preview-arrow"
            style={{ width: `${SIZE}px`, height: `${SIZE}px`, filter: arrowFilter(shades()), "transform-origin": `${TIP.x}px ${TIP.y}px` }}
          >
            {arrowSvg(shades())}
          </div>
          <Show when={label()}>
            <span class="cursor-preview-badge" style={{ ...BADGE_STYLE, ...badgePaint(shades()), "margin-left": `${BADGE_GAP}px` }}>
              {label()}
            </span>
          </Show>
        </div>
      </div>
    </div>
  )
}
