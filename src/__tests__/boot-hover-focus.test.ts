import { describe, it, expect, beforeEach } from "vitest"
import { containerBoot } from "ojplay/host/boot"

/**
 * The container page lends Unity focus while the pointer is over it, RUN
 * rather than read.
 *
 * UI Toolkit's default event system drops every pointer and wheel event while
 * Application.isFocused is false on macOS, Windows and Linux, and a browser on
 * those counts. So once the editor beside the preview took focus, the wheel
 * stopped scrolling the preview (measured on play.onejs.com, 10 Dec: 75 wheel
 * events reached the canvas, the ScrollView stayed at 0). A synthetic focus
 * event on the window re-arms Unity without moving the page's real focus.
 *
 * Like the audio deferral, the rule lives in a template string, so this pulls
 * the IIFE out and runs it against fakes.
 */
const script = containerBoot({
    runtime: "/runtime/x", manifest: {}, bundle: "function bundle(){}", report: "function report(){}",
})

/** What the script reads of an event: a pointer's has its kind, a focus or blur does not. */
interface Heard { isTrusted: boolean, pointerType?: string }

interface Harness {
    focused: { value: boolean }
    sent: string[]
    fire: (target: "window" | "root", type: string, event?: Heard) => void
}

function run(): Harness {
    const at = script.indexOf(";(function lendFocusToPointer()")
    expect(at, "lendFocusToPointer is gone from host/boot.mjs").toBeGreaterThan(-1)
    const body = script.slice(at, script.indexOf("\n})()", at) + "\n})()".length)

    const focused = { value: false }
    const sent: string[] = []
    type Listener = (e: Heard) => void
    const on = { window: new Map<string, Listener[]>(), root: new Map<string, Listener[]>() }
    const adder = (where: Map<string, Listener[]>) => (type: string, fn: Listener) => {
        where.set(type, [...(where.get(type) ?? []), fn])
    }
    const document = {
        hasFocus: () => focused.value,
        documentElement: { addEventListener: adder(on.root) },
    }
    class FocusEvent { readonly isTrusted = false; constructor(readonly type: string) {} }
    // Like the browser, a dispatched event reaches the window's own listeners.
    const dispatchEvent = (e: FocusEvent) => { sent.push(e.type); for (const fn of on.window.get(e.type) ?? []) fn(e); return true }

    new Function("document", "addEventListener", "dispatchEvent", "FocusEvent", body)(
        document, adder(on.window), dispatchEvent, FocusEvent)

    return {
        focused, sent,
        fire: (target, type, event = { isTrusted: true, pointerType: "mouse" }) => { for (const fn of on[target].get(type) ?? []) fn(event) },
    }
}

describe("the container page lends Unity focus under the pointer", () => {
    let h: Harness
    beforeEach(() => { h = run() })

    it("tells Unity it is focused when the pointer moves over an unfocused page", () => {
        h.fire("window", "pointermove")
        expect(h.sent).toEqual(["focus"])
    })

    /** pointermove fires on every move; Unity hears one focus, not hundreds. */
    it("lends once, however often the pointer moves", () => {
        h.fire("window", "pointermove")
        h.fire("window", "pointermove")
        h.fire("window", "wheel")
        expect(h.sent).toEqual(["focus"])
    })

    /** A Next pill hands focus to the editor with the pointer still on the game, and the wheel comes next. */
    it("lends on a wheel with no move before it", () => {
        h.fire("window", "wheel")
        expect(h.sent).toEqual(["focus"])
    })

    it("sends nothing while the page has real focus", () => {
        h.focused.value = true
        h.fire("window", "pointermove")
        h.fire("window", "wheel")
        h.fire("root", "pointerleave")
        expect(h.sent).toEqual([])
    })

    it("takes the focus back when the pointer leaves a page that is still unfocused", () => {
        h.fire("window", "pointermove")
        h.fire("root", "pointerleave")
        expect(h.sent).toEqual(["focus", "blur"])
        // And lends again on the way back in.
        h.fire("window", "pointermove")
        expect(h.sent).toEqual(["focus", "blur", "focus"])
    })

    /**
     * A pointer that cannot hover leaves the page when it lifts, before its touchend. A blur there
     * made Unity drop the touchend, so whatever a finger dragged stayed held (staging, 23 Dec: 9 of 9).
     */
    it.each(["touch", "pen"])("keeps the loan when a %s lifts, so Unity hears the end of the drag", (pointerType) => {
        h.fire("window", "pointermove", { isTrusted: true, pointerType })
        h.fire("root", "pointerleave", { isTrusted: true, pointerType })
        expect(h.sent).toEqual(["focus"])
    })

    /** Clicked into while lent: the focus is real now, and leaving must not tell Unity otherwise. */
    it("leaves real focus alone when the pointer leaves", () => {
        h.fire("window", "pointermove")
        h.focused.value = true
        h.fire("root", "pointerleave")
        expect(h.sent).toEqual(["focus"])
    })

    /** Clicked into while lent, then a Next pill hands focus to the editor: the next wheel must lend again. */
    it("lends again after the browser's own blur", () => {
        h.fire("window", "pointermove")
        h.focused.value = true
        h.fire("window", "focus")
        h.focused.value = false
        h.fire("window", "blur")
        h.fire("window", "wheel")
        expect(h.sent).toEqual(["focus", "focus"])
    })

    /** Its own synthetic focus must not count as the browser's and end the loan it just made. */
    it("is not fooled by its own events", () => {
        h.fire("window", "pointermove")
        h.fire("window", "pointermove")
        expect(h.sent).toEqual(["focus"])
    })

    it("does not send a blur it never lent", () => {
        h.fire("root", "pointerleave")
        expect(h.sent).toEqual([])
    })
})
