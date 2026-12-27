import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { BESIDE_FRAME, BESIDE_PAGE } from "../host/beside.mjs"

/**
 * The page that holds a cart's two frames, run against frames that only talk.
 *
 * What the two documents look like together, that no picture is lost and no sound cut, needs a
 * browser. This is the order of the words between them, and what the page does when one of them
 * does not go as planned: the cart that was running must still be the one on screen.
 */
type Word = { type: string, payload: Record<string, unknown> }
interface Fake { address: string, style: Record<string, string>, heard: Word[], tell(type: string, payload?: object): void, post(data: object): void, removed: boolean, element: unknown }

const origin = "https://cart.example"
let frames: Fake[]
let listeners: Record<string, ((e: unknown) => void)[]>
let lockHolder: unknown
/** What has the keys in the page, and whether the page itself has them. */
let active: unknown
let pageHasKeys: boolean
/** What a frame answers to a word, by the word. The tests change it. */
let answers: Record<string, (frame: Fake, payload: Record<string, unknown>) => void>
let consoleLines: Word[]

function element(tag: string): Record<string, unknown> {
    const own: Record<string, ((e: unknown) => void)[]> = {}
    const made: Record<string, unknown> = {
        style: {}, append() {}, getAnimations: () => [], animate: () => ({ cancel() {} }), focus() { active = made }, blur() { if (active === made) active = null },
        addEventListener: (type: string, fn: (e: unknown) => void) => { (own[type] ??= []).push(fn) },
        fire: (type: string, e: object) => { for (const fn of own[type] ?? []) fn({ type, preventDefault() {}, ...e }) },
        requestPointerLock() { lockHolder = made; for (const fn of listeners.pointerlockchange ?? []) fn({}); return Promise.resolve() },
        remove() { made.removed = true },
    }
    if (tag === "iframe") {
        const contentWindow = {
            postMessage: (data: { source: string } & Word) => {
                if (data.source !== "oj-host") return
                fake.heard.push({ type: data.type, payload: data.payload })
                queueMicrotask(() => answers[data.type]?.(fake, data.payload))
            },
        }
        const fake: Fake = {
            element: made, get address() { return made.src as string }, get style() { return made.style as Record<string, string> }, get removed() { return made.removed === true },
            heard: [], tell: (type, payload = {}) => fake.post({ source: "oj-frame", type, payload }),
            post: (data) => { for (const fn of listeners.message ?? []) fn({ source: contentWindow, origin, data }) },
        }
        made.contentWindow = contentWindow
        frames.push(fake)
        // The document loads.
        queueMicrotask(() => fake.tell("here"))
    }
    return made
}

let holds: Record<string, unknown>[]
function page(options: object = {}, nested = false) {
    const doc = {
        createElement: (tag: string) => { const e = element(tag); if (tag === "div") holds.push(e); return e },
        addEventListener: (type: string, fn: (e: unknown) => void) => { (listeners[type] ??= []).push(fn) },
        exitPointerLock: () => { lockHolder = null; for (const fn of listeners.pointerlockchange ?? []) fn({}) },
        get pointerLockElement() { return lockHolder }, get activeElement() { return active }, hasFocus: () => pageHasKeys,
    }
    const window = { top: nested ? {} : null as unknown }
    if (!nested) window.top = window
    const make = new Function("window", "document", "location", "addEventListener", "removeEventListener", BESIDE_PAGE + "\nreturn makeBeside")(
        window, doc, { origin }, doc.addEventListener, (type: string, fn: (e: unknown) => void) => { listeners[type] = listeners[type]!.filter((f) => f !== fn) })
    return make({ frame: "/cart", apart: "/cart?apart", into: { append() {} }, hear: (type: string, payload: Record<string, unknown>) => consoleLines.push({ type, payload }), ...options })
}
const said = (frame: Fake) => frame.heard.map((w) => w.type)
const shown = () => frames.filter((f) => !f.removed && f.style.opacity === "1").sort((a, b) => Number(b.style.zIndex) - Number(a.style.zIndex))[0]!

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    frames = []; listeners = {}; lockHolder = null; active = null; pageHasKeys = true; consoleLines = []; holds = []
    answers = {
        first: (f, { source }) => f.tell(source === null ? "empty" : "ready", { ms: 5, apart: f.address.includes("apart"), beside: true }),
        ask: (f, { name }) => f.tell("answer " + name, { value: name === "drawn" ? null : false }),
        leave: (f) => f.tell("left", { left: { state: "s", now: 1, held: [] }, touched: true, focused: true }),
        start: (f) => { f.tell("started", { ms: 400 }); f.tell("live") },
        swap: (f) => f.tell("swapped", { ms: 480 }),
    }
})
afterEach(() => { vi.useRealTimers() })

describe("new code beside the running cart", () => {
    it("starts it in a second frame, and shows that one once it is live", async () => {
        const beside = page()
        expect(await beside.first("one")).toBe(5)
        await beside.swap("two")
        expect(frames.map((f) => f.address)).toEqual(["/cart", "/cart?apart"])
        expect(said(frames[0]!).filter((w) => w !== "ask")).toEqual(["first", "leave", "hidden"])
        expect(said(frames[1]!)).toEqual(["first", "start", "shown"])
        expect(frames[1]!.heard[1]!.payload).toMatchObject({ source: "two", left: { state: "s" }, touched: true })
        expect(shown()).toBe(frames[1])
        // The old cart ends a moment later, once its picture and sound are gone.
        vi.advanceTimersByTime(150)
        expect(said(frames[0]!).at(-1)).toBe("end")
    })

    it("goes back and forth between the two, and opens no third", async () => {
        const beside = page()
        await beside.first("one")
        for (const source of ["two", "three", "four"]) { await beside.swap(source); vi.advanceTimersByTime(200) }
        expect(frames.length).toBe(2)
        expect(shown()).toBe(frames[1])
    })

    it("never covers new code while it gets ready, since a covered frame is drawn once a second", async () => {
        const beside = page()
        await beside.first("one")
        let ready: Record<string, string> = {}
        answers.start = (f) => { ready = { ...f.style }; f.tell("live") }
        await beside.swap("two")
        expect(Number(ready.zIndex)).toBeGreaterThan(2)
        expect(Number(ready.opacity)).toBeGreaterThan(0)
        expect(ready.pointerEvents).toBe("none")
    })

    it("hands on the frames the old cart runs meanwhile", async () => {
        const beside = page()
        await beside.first("one")
        answers.start = (f) => { frames[0]!.tell("frames", { frames: [{ at: 1 }] }); f.tell("live") }
        await beside.swap("two")
        expect(frames[1]!.heard.find((w) => w.type === "frames")!.payload).toEqual({ frames: [{ at: 1 }] })
    })

    it("keeps the old cart on screen when the new one does not run, and says why", async () => {
        const beside = page()
        await beside.first("one")
        answers.start = (f) => f.tell("broken", { message: "no is not defined" })
        await expect(beside.swap("two")).rejects.toThrow("no is not defined")
        expect(shown()).toBe(frames[0])
        expect(said(frames[0]!).slice(-2)).toEqual(["leave", "stay"])
        expect(said(frames[1]!).at(-1)).toBe("end")
        // And the next save works.
        answers.start = (f) => f.tell("live")
        await beside.swap("three")
        expect(shown()).toBe(frames[1])
    })

    it("keeps the old cart when the new one never answers", async () => {
        const beside = page()
        await beside.first("one")
        answers.start = () => {}
        const swap = beside.swap("two")
        const outcome = expect(swap).rejects.toThrow("did not answer live or broken in 20 s")
        await vi.advanceTimersByTimeAsync(20000)
        await outcome
        expect(shown()).toBe(frames[0])
    })
})

describe("a swap in place instead", () => {
    const inPlace = async (beside: { swap(source: string, keep?: boolean): Promise<number> }, keep = true) => {
        await beside.swap("two", keep)
        expect(said(frames[0]!).at(-1)).toBe("swap")
        expect(shown()).toBe(frames[0])
    }

    it("on a browser that gives the second frame no thread of its own, which is asked once", async () => {
        const beside = page()
        await beside.first("one")
        answers.first = (f) => f.tell("error", { message: "no thread of its own" })
        await inPlace(beside)
        await inPlace(beside)
        expect(frames.filter((f) => !f.removed)).toEqual([frames[0]])
        expect(frames.length).toBe(2)
    })

    it("on a container that cannot start beside", async () => {
        answers.first = (f) => f.tell("ready", { ms: 5, apart: false, beside: false })
        const beside = page()
        await beside.first("one")
        await inPlace(beside)
        expect(frames.length).toBe(1)
    })

    it("for a cart that is connected to somebody or fills the memory, without opening a second", async () => {
        answers.ask = (f, { name }) => f.tell("answer " + name, { value: name === "alone" })
        const beside = page()
        await beside.first("one")
        await inPlace(beside)
        expect(frames.length).toBe(1)
    })

    it("for a cart that became so after the second was opened", async () => {
        const beside = page()
        await beside.first("one")
        answers.leave = (f) => f.tell("left", { left: null, touched: true, focused: true })
        await inPlace(beside)
    })

    it("when nothing is to be kept", async () => {
        const beside = page()
        await beside.first("one")
        await inPlace(beside, false)
        expect(frames.length).toBe(1)
    })

    it("fails when the cart does not start", async () => {
        const beside = page()
        await beside.first("one")
        answers.swap = (f) => f.tell("swapped", { ms: -1 })
        await expect(beside.swap("two", false)).rejects.toThrow("the cart failed to start")
    })
})

describe("the mouse a cart has locked", () => {
    it("stays locked over a swap, and moves the cart that shows", async () => {
        const beside = page()
        await beside.first("one")
        frames[0]!.tell("lock")
        expect(frames[0]!.heard.at(-1)).toEqual({ type: "locked", payload: { on: true, refused: false } })
        await beside.swap("two")
        expect(frames[1]!.heard.at(-1)).toEqual({ type: "shown", payload: { focus: true, lock: true } })
        const hold = lockHolder as { fire(type: string, e: object): void }
        hold.fire("pointermove", { movementX: 3, movementY: -2, target: {} })
        expect(frames[1]!.heard.at(-1)).toEqual({ type: "mouse", payload: { type: "pointermove", of: { movementX: 3, movementY: -2 } } })
        // The old cart, unloading, lets go of a mouse that is no longer its own.
        frames[0]!.tell("unlock")
        expect(lockHolder).toBe(hold)
        frames[1]!.tell("unlock")
        expect(lockHolder).toBe(null)
        expect(frames[1]!.heard.at(-1)).toEqual({ type: "locked", payload: { on: false, refused: false } })
    })

    it("is told when the browser refuses", async () => {
        const beside = page()
        await beside.first("one")
        for (const fn of listeners.pointerlockerror!) fn({})
        expect(frames[0]!.heard.at(-1)).toEqual({ type: "locked", payload: { on: false, refused: true } })
    })
})

it("lays the second frame over the cart for a moment when it is up, but never puts one under that is starting", async () => {
    const beside = page()
    await beside.first("one")
    beside.soon()
    await vi.advanceTimersByTimeAsync(100)
    expect(frames[1]!.style.zIndex).toBe(3)
    expect(frames[1]!.style.opacity).toBe("0.002")
    await vi.advanceTimersByTimeAsync(100)
    expect(frames[1]!.style.zIndex).toBe(1)

    const other = page()
    await other.first("one")
    answers.start = () => {}
    const swapped = other.swap("two")
    await vi.advanceTimersByTimeAsync(300)
    const next = frames.at(-1)!
    expect(next.style.zIndex).toBe(3)
    next.tell("started", { ms: 1 })
    next.tell("live")
    await swapped
    expect(next.style.zIndex).toBe(2)
})

describe("what the running cart draws with", () => {
    const set = (n: number) => ({ v: 1, pipes: Array(n).fill({}), computes: [] })
    let drawn: object[]
    beforeEach(() => {
        drawn = []
        answers.ask = (f, { name }) => f.tell("answer " + name, { value: name === "drawn" ? drawn.shift() ?? set(0) : false })
        answers.prepare = (f) => f.tell("prepared")
    })

    it("is made in the second frame as soon as that is up, and what came since before the old cart is left", async () => {
        const beside = page()
        await beside.first("one")
        drawn.push(set(3), set(1))
        beside.soon()
        await vi.advanceTimersByTimeAsync(0)
        expect(said(frames[1]!)).toEqual(["first", "prepare"])
        await beside.swap("two")
        expect(frames[1]!.heard.filter((w) => w.type === "prepare").map((w) => (w.payload.set as { pipes: object[] }).pipes.length)).toEqual([3, 1])
        expect(said(frames[1]!)).toEqual(["first", "prepare", "prepare", "start", "shown"])
        expect(said(frames[0]!).indexOf("leave")).toBeGreaterThan(said(frames[0]!).lastIndexOf("ask"))
    })

    it("does not hold new code back when it is never made", async () => {
        const beside = page()
        await beside.first("one")
        drawn.push(set(1))
        answers.prepare = () => {}
        const swapped = beside.swap("two")
        await vi.advanceTimersByTimeAsync(20000)
        await expect(swapped).resolves.toBeGreaterThanOrEqual(0)
        expect(shown()).toBe(frames[1])
    })
})

describe("the keys", () => {
    const shownSays = (frame: Fake) => frame.heard.findLast((w) => w.type === "shown")!.payload.focus
    // The cart had them once, so its frame is still what this page would give them to, but they are in the code beside it.
    async function typingBeside(nested: boolean) {
        const beside = page({}, nested)
        await beside.first("one")
        active = frames[0]!.element
        pageHasKeys = false
        answers.leave = (f) => f.tell("left", { left: { state: "s", now: 1, held: [] }, touched: true, focused: false })
        await beside.swap("two")
    }

    it("stay in the editor, for somebody who types on while the new code comes in", async () => {
        await typingBeside(true)
        expect(shownSays(frames[1]!)).toBe(false)
        expect(active).toBe(frames[0]!.element)
    })

    /** The keys come back to the page. The cart says it has them once `has` does. Every element given or relieved of them, in order. */
    async function comeBack(has: () => boolean) {
        const moves: string[] = []
        for (const [i, { element }] of frames.entries()) for (const what of ["focus", "blur"] as const) {
            const real = element[what] as () => void
            element[what] = () => { moves.push(what + " " + i); real() }
        }
        const ask = answers.ask!
        answers.ask = (f, payload) => payload.name === "keys" ? f.tell("answer keys", { value: has() }) : ask(f, payload)
        pageHasKeys = true
        for (const fn of listeners.focus!) fn({})
        return moves
    }

    it("go to the cart that shows when they come back to the page", async () => {
        await typingBeside(true)
        const moves = await comeBack(() => active === frames[1]!.element)
        // Not yet: given on from within the event, the browser takes them away again (beside-keys.e2e.test.ts).
        expect(moves).toEqual([])
        await vi.advanceTimersByTimeAsync(1000)
        expect(moves).toEqual(["blur 1", "focus 1"])
        expect(active).toBe(frames[1]!.element)
    })

    it("are left alone when a click brought them to the cart, though it hears of them a moment late", async () => {
        await typingBeside(true)
        let asked = 0
        const moves = await comeBack(() => ++asked > 1)
        await vi.advanceTimersByTimeAsync(1000)
        expect(moves).toEqual([])
    })

    it("are given again when the cart lost them on the way", async () => {
        await typingBeside(true)
        let asked = 0
        const moves = await comeBack(() => ++asked > 4)
        await vi.advanceTimersByTimeAsync(1000)
        expect(moves).toEqual(["blur 1", "focus 1"])
        asked = -8
        for (const fn of listeners.focus!) fn({})
        await vi.advanceTimersByTimeAsync(1000)
        expect(moves.length).toBeGreaterThan(4)
    })

    it("are not taken from somebody who went on typing elsewhere, nor asked for ever", async () => {
        await typingBeside(true)
        const moves = await comeBack(() => false)
        pageHasKeys = false
        await vi.advanceTimersByTimeAsync(1000)
        expect(moves).toEqual([])
        pageHasKeys = true
        for (const fn of listeners.focus!) fn({})
        await vi.advanceTimersByTimeAsync(5000)
        const all = moves.length
        await vi.advanceTimersByTimeAsync(5000)
        expect(moves.length).toBe(all)
    })

    it("are the new cart's in a page of its own, though the save was made in another window", async () => {
        await typingBeside(false)
        expect(shownSays(frames[1]!)).toBe(true)
        expect(active).toBe(frames[1]!.element)
    })
})

it("passes on what the site's own code in a frame says, with whether that frame shows", async () => {
    const heard: unknown[] = []
    const beside = page({ relay: (message: unknown, shows: boolean) => heard.push([message, shows]) })
    await beside.first("one")
    beside.soon()
    await vi.advanceTimersByTimeAsync(0)
    frames[0]!.post({ source: "oj", type: "painted" })
    frames[1]!.post({ source: "oj", type: "console" })
    expect(heard).toEqual([[{ source: "oj", type: "painted" }, true], [{ source: "oj", type: "console" }, false]])
})

it("the frame's script parses", () => {
    expect(() => new Function("canvas", "manifest", "startGame", "engine", BESIDE_FRAME)).not.toThrow()
})
