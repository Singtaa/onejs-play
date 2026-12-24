import { describe, expect, it, vi } from "vitest"
import { keepPressOrder } from "../press-order"

/**
 * A page with Unity in it: real DOM event order (the window's capture, then the
 * canvas), and a player that reads the mouse once a frame, as Unity's does.
 */
function page() {
    class MouseEvent { type: string; target: unknown; stopped = false
        constructor(type: string, init: Record<string, unknown> = {}) { this.type = type; Object.assign(this, init) }
        stopImmediatePropagation() { this.stopped = true }
    }
    const capture = new Map<string, Set<(e: unknown) => void>>()
    let frames: (() => void)[] = []
    const seen: string[] = [], pressed: string[] = [], released: string[] = []
    let place = "", went: ("down" | "up")[] = []
    const canvas = {
        dispatchEvent(event: any) {
            event.target ??= canvas
            for (const fn of capture.get(event.type) ?? []) if (!event.stopped) fn(event)
            if (event.stopped) return
            seen.push(`${event.type} ${event.clientX}`)
            if (event.type === "mousemove") place = `${event.clientX}`
            else went.push(event.type === "mousedown" ? "down" : "up")
        },
    }
    const view = {
        MouseEvent,
        requestAnimationFrame: (fn: () => void) => { frames.push(fn) },
        addEventListener: (type: string, fn: (e: unknown) => void, how: unknown) => { expect(how).toBe(true); (capture.get(type) ?? capture.set(type, new Set()).get(type)!).add(fn) },
        removeEventListener: (type: string, fn: (e: unknown) => void) => { capture.get(type)?.delete(fn) },
    }
    const send = (type: string, x: number, buttons = 1) => canvas.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: 9, button: 0, buttons }))
    /** One page frame. The container's tick comes before Unity's, the order that could let go too early. */
    const frame = () => {
        const due = frames; frames = []
        for (const fn of due) fn()
        for (const what of went) (what === "down" ? pressed : released).push(place)
        went = []
    }
    return { view, send, frame, seen, pressed, released, listeners: () => [...capture.values()].reduce((n, s) => n + s.size, 0) }
}
const free = { locked: () => false, released: () => {} }

describe("a press and a move in one frame", () => {
    it("presses where the press was, and releases where the release was", () => {
        const p = page()
        const released = vi.fn()
        keepPressOrder(p.view, { locked: () => false, released })
        p.send("mousemove", 100, 0)
        p.send("mousedown", 100)
        p.send("mousemove", 140)
        p.send("mousemove", 172)
        p.send("mouseup", 172, 0)
        expect(released).not.toHaveBeenCalled()
        for (let i = 0; i < 4; i++) p.frame()
        expect([p.pressed, p.released]).toEqual([["100"], ["172"]])
        expect(released).toHaveBeenCalledTimes(1)
        // The place in between was never one Unity could have read.
        expect(p.seen).toEqual(["mousemove 100", "mousedown 100", "mousemove 172", "mouseup 172"])
    })

    it("pressed the wrong place without it, so this page is not blind", () => {
        const p = page()
        p.send("mousemove", 100, 0)
        p.send("mousedown", 100)
        p.send("mousemove", 172)
        p.frame()
        expect(p.pressed).toEqual(["172"])
    })

    it("holds nothing back from an ordinary click, a move that goes nowhere, or a drag under way", () => {
        const p = page()
        keepPressOrder(p.view, free)
        p.send("mousemove", 100, 0)
        p.send("mousedown", 100)
        p.send("mousemove", 100)
        p.send("mouseup", 100, 0)
        expect(p.seen).toHaveLength(4)
        for (let i = 0; i < 2; i++) p.frame()
        p.send("mousedown", 100)
        for (let i = 0; i < 2; i++) p.frame()
        p.send("mousemove", 130)
        expect(p.seen.at(-1)).toBe("mousemove 130")
    })

    it("gives each of two quick presses its own place", () => {
        const p = page()
        keepPressOrder(p.view, free)
        p.send("mousemove", 100, 0)
        p.send("mousedown", 100)
        p.send("mousemove", 200)
        p.send("mouseup", 200, 0)
        p.send("mousedown", 200)
        p.send("mousemove", 300)
        p.send("mouseup", 300, 0)
        for (let i = 0; i < 8; i++) p.frame()
        expect([p.pressed, p.released]).toEqual([["100", "200"], ["200", "300"]])
    })

    it("leaves a locked pointer alone", () => {
        const p = page()
        keepPressOrder(p.view, { locked: () => true, released: () => {} })
        p.send("mousedown", 100)
        p.send("mousemove", 172)
        expect(p.seen).toEqual(["mousedown 100", "mousemove 172"])
    })

    it("hands over what is held when the game is swapped, and leaves no listener", () => {
        const p = page()
        const letGo = keepPressOrder(p.view, free)
        p.send("mousedown", 100)
        p.send("mousemove", 172)
        p.send("mouseup", 172, 0)
        letGo()
        expect(p.seen).toEqual(["mousedown 100", "mousemove 172", "mouseup 172"])
        expect(p.listeners()).toBe(0)
        p.frame(); p.frame()
        expect(p.seen).toHaveLength(3)
    })
})
