/**
 * The keys a cart claims from the browser, for the page's adapter (adapter.ts).
 * A list the cart gives rather than one for all: F1 opens the browser's help,
 * and only a cart that binds it knows that nobody wants the help.
 */
import { keyNameFromDomCode, resolveKeyName } from "onejs-unity/input"

let claimed: ReadonlySet<string> = new Set()

const MODIFIERS: ReadonlySet<string> = new Set(["LeftShift", "RightShift", "LeftCtrl", "RightCtrl", "LeftAlt", "RightAlt", "LeftMeta", "RightMeta"])

/**
 * Keeps the browser from acting on keys the cart uses itself, while the cart has
 * the keyboard: its help on F1, its search on F3, a reload on F5.
 *
 *     claimKeys(["F1", "F2", "F3"])
 *
 * The list replaces the one before it, so give it again when the player binds
 * other keys; `[]` gives them all back. Names are `input`'s: "F1", "Tab",
 * "KeyQ". A claimed key still types into a text field, and pressed with Ctrl,
 * Alt or Meta it is the browser's as ever, so Ctrl+R reloads for a cart that
 * claims R. Some keys no page is given, F11 among them on some browsers. Does
 * nothing outside a browser.
 */
export function claimKeys(names: readonly string[]): void {
    const next = new Set<string>()
    for (const name of names) {
        const key = keyNameFromDomCode(name) ?? resolveKeyName(name)
        if (key === null) throw new Error(`[oj] claimKeys: "${name}" is not a key name. Use a Unity name ("F1", "Space") or a DOM code ("KeyQ").`)
        next.add(key)
    }
    claimed = next
}

/**
 * The event whose default holds the browser back from a claimed key, or null
 * when the press is the browser's. A key that types is held at its keypress:
 * without its keydown's default there is no keypress, which is where Unity's
 * text input reads characters (see PREVENT_DEFAULT_PRESS_CODES in adapter.ts).
 */
export function claimedAt(event: { code: string, key?: string, ctrlKey?: boolean, altKey?: boolean, metaKey?: boolean }): "keydown" | "keypress" | null {
    if (claimed.size === 0) return null
    const name = keyNameFromDomCode(event.code)
    if (name === null || !claimed.has(name)) return null
    if ((event.ctrlKey || event.altKey || event.metaKey) && !MODIFIERS.has(name)) return null
    return event.key !== undefined && (event.key.length === 1 || event.key === "Enter") ? "keypress" : "keydown"
}
