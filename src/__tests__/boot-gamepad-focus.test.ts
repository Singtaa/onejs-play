import { describe, expect, it, vi } from "vitest"
import { containerBoot } from "ojplay/host/boot"

/**
 * A browser shows every page on the screen the same gamepads, so the boot
 * answers for them by the page's focus. It is run here as the source a document
 * inlines, against a page whose focus and gamepad the test moves.
 */
function page() {
    const source = containerBoot({ runtime: "https://runtime.test", manifest: {}, bundle: "", report: "" } as Parameters<typeof containerBoot>[0])
    const at = source.indexOf("(function gamepadsFollowFocus()")
    expect(at, "gamepadsFollowFocus is gone from host/boot.mjs").toBeGreaterThan(-1)
    const end = source.indexOf("\n})()", at)
    const listeners: Record<string, () => void> = {}
    const pad = { id: "test", index: 1, connected: true, mapping: "standard", timestamp: 5, axes: [0.5, -1], buttons: [0, 0].map((value) => ({ value, pressed: value > 0, touched: value > 0 })), vibrationActuator: { reset: vi.fn(async () => "complete") } }
    const state = { focus: true, pad: pad as typeof pad | null, refused: false }
    class Navigator { getGamepads() { if (state.refused) throw new Error("not allowed here"); return [null, state.pad] } }
    const navigator = new Navigator() as unknown as { getGamepads(): Array<typeof pad | null> }
    new Function("Navigator", "navigator", "document", "addEventListener", source.slice(at, end + 5))(
        Navigator, navigator, { hasFocus: () => state.focus }, (type: string, f: () => void) => { listeners[type] = f })
    const press = (i: number, on: boolean) => { pad.buttons[i] = { value: on ? 1 : 0, pressed: on, touched: on } }
    return { state, pad, press, blur: () => { state.focus = false; listeners.blur!() }, read: () => navigator.getGamepads()[1]!, all: () => navigator.getGamepads() }
}

describe("a gamepad and the page's focus", () => {
    it("is the browser's own while the page has the focus, holes and all", () => {
        const p = page()
        p.press(0, true)
        expect(p.all()).toEqual([null, p.pad])
        expect(p.read()).toBe(p.pad)
    })

    it("is there without the focus, with nothing pressed, its sticks at rest and nothing to shake", () => {
        const p = page()
        p.press(0, true)
        p.state.focus = false
        expect(p.read()).toMatchObject({ id: "test", index: 1, connected: true, mapping: "standard", axes: [0, 0], buttons: [{ pressed: false, value: 0 }, { pressed: false, value: 0 }], vibrationActuator: null })
    })

    it("holds back a button that is down when the focus comes back until it is let go, and no other", () => {
        const p = page()
        p.blur()
        p.press(0, true)
        p.state.focus = true
        expect(p.read().buttons.map((b) => b.pressed)).toEqual([false, false])
        expect(p.read().axes).toEqual([0.5, -1])
        p.press(1, true)
        expect(p.read().buttons.map((b) => b.pressed)).toEqual([false, true])
        p.press(0, false)
        expect(p.read()).toBe(p.pad)
        p.press(0, true)
        expect(p.read().buttons.map((b) => b.pressed)).toEqual([true, true])
    })

    it("does so for a page that asked for nothing while it was away", () => {
        const p = page()
        expect(p.read()).toBe(p.pad)
        p.blur()
        p.press(1, true)
        p.state.focus = true
        expect(p.read().buttons[1]!.pressed).toBe(false)
    })

    it("stops a rumble when the focus goes", () => {
        const p = page()
        p.blur()
        expect(p.pad.vibrationActuator.reset).toHaveBeenCalledTimes(1)
    })

    it("refuses as the browser does where the page may not ask, and a blur there throws nothing", () => {
        const p = page()
        p.state.refused = true
        expect(() => p.all()).toThrow("not allowed here")
        expect(() => p.blur()).not.toThrow()
    })
})
