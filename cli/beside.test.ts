import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { BESIDE_PAGE, besideFrame } from "../host/beside.mjs"

/**
 * The page that holds a cart's two frames, run against frames that only talk.
 *
 * What the two documents look like together, that no picture is lost and no sound cut, needs a
 * browser. This is the order of the words between them, and what the page does when one of them
 * does not go as planned: the cart that was running must still be the one on screen.
 */
type Word = { type: string, payload: Record<string, unknown> }
interface Fake { address: string, style: Record<string, string>, heard: Word[], messages: object[], tell(type: string, payload?: object): void, post(data: object): void, removed: boolean, element: Record<string, unknown> }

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
                if (data.source !== "oj-host") return fake.messages.push(data)
                fake.heard.push({ type: data.type, payload: data.payload })
                queueMicrotask(() => answers[data.type]?.(fake, data.payload))
            },
        }
        const fake: Fake = {
            element: made, get address() { return made.src as string }, get style() { return made.style as Record<string, string> }, get removed() { return made.removed === true },
            messages: [], heard: [], tell: (type, payload = {}) => fake.post({ source: "oj-frame", type, payload }),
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
        window, doc, { href: "https://page.example/" }, doc.addEventListener, (type: string, fn: (e: unknown) => void) => { listeners[type] = listeners[type]!.filter((f) => f !== fn) })
    return make({ frame: origin + "/cart", apart: origin + "/cart?apart", into: { append() {} }, hear: (type: string, payload: Record<string, unknown>) => consoleLines.push({ type, payload }), ...options })
}
const said = (frame: Fake) => frame.heard.map((w) => w.type)
const shown = () => frames.filter((f) => !f.removed && f.style.opacity === "1").sort((a, b) => Number(b.style.zIndex) - Number(a.style.zIndex))[0]!

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    frames = []; listeners = {}; lockHolder = null; active = null; pageHasKeys = true; consoleLines = []; holds = []
    answers = {
        first: (f, { source }) => f.tell(source === null ? "empty" : "ready", { ms: 5, apart: f.address.includes("apart"), beside: true }),
        ask: (f, { name }) => f.tell("answer " + name, { value: name === "drawn" ? null : false }),
        leave: (f) => f.tell("left", { left: { state: "s", now: 1, held: [] }, touched: true }),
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
        expect(frames.map((f) => f.address)).toEqual([origin + "/cart", origin + "/cart?apart"])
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
        beside.post({ type: "file" }, true)
        expect(frames[1]!.messages).toEqual([])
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
        answers.leave = (f) => f.tell("left", { left: null, touched: true })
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
        active = shown().element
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
        await beside.swap("two")
    }

    it("stay in the code when typing starts during a swap", async () => {
        const beside = page({}, true)
        await beside.first("one")
        active = shown().element
        // Even a frame that still reports focus at leave cannot speak for the end of the swap.
        answers.leave = (f) => f.tell("left", { left: {}, focused: true })
        answers.start = (f) => {
            pageHasKeys = false
            f.tell("live")
        }
        await beside.swap("two")
        expect(shownSays(shown())).toBe(false)
        vi.advanceTimersByTime(150)
        expect(active).toBe(frames[0]!.element)
    })

    it("keeps only the shown cart in the Tab order", async () => {
        const beside = page()
        await beside.first("one")
        active = shown().element
        const order = () => frames.map((f) => f.element.tabIndex ?? 0)
        beside.soon()
        await vi.advanceTimersByTimeAsync(200)
        expect(order()).toEqual([0, -1])
        answers.start = () => {}
        const swap = beside.swap("two")
        await vi.advanceTimersByTimeAsync(0)
        expect(order()).toEqual([0, -1])
        frames[1]!.element.focus = () => {
            expect(order()).toEqual([0, 0])
            active = frames[1]!.element
        }
        frames[1]!.tell("live")
        await swap
        expect(order()).toEqual([-1, 0])
        expect(active).toBe(shown().element)
    })

    it("stay in the editor, for somebody who types on while the new code comes in", async () => {
        await typingBeside(true)
        expect(shownSays(frames[1]!)).toBe(false)
        expect(active).toBe(frames[0]!.element)
    })

    it("go to the cart that shows when they come back to the page", async () => {
        await typingBeside(true)
        for (const fn of listeners.focus!) fn({})
        // Not yet: given on from within the event, the browser takes them away again (beside-keys.e2e.test.ts).
        expect(active).toBe(frames[0]!.element)
        vi.advanceTimersByTime(1)
        expect(active).toBe(frames[1]!.element)
    })

    it("are left alone when they went on at once, to a cart that was clicked", async () => {
        await typingBeside(true)
        for (const fn of listeners.focus!) fn({})
        for (const fn of listeners.blur!) fn({})
        vi.advanceTimersByTime(1)
        expect(active).toBe(frames[0]!.element)
    })

    it("go on to the cart that shows when a click still went to the one that leaves", async () => {
        await typingBeside(true)
        pageHasKeys = true
        await vi.advanceTimersByTimeAsync(150)
        expect(active).toBe(frames[1]!.element)
    })

    it("stay in the editor when the old cart is put away and nobody clicked", async () => {
        await typingBeside(true)
        await vi.advanceTimersByTimeAsync(150)
        expect(active).toBe(frames[0]!.element)
    })

    it("are the new cart's in a page of its own, though the save was made in another window", async () => {
        await typingBeside(false)
        expect(shownSays(frames[1]!)).toBe(true)
        expect(active).toBe(frames[1]!.element)
    })
})

it("ends the cart that left before new code starts in its frame, however soon the next save comes", async () => {
    const beside = page()
    await beside.first("one")
    await beside.swap("two")
    const again = beside.swap("three")
    await vi.advanceTimersByTimeAsync(200)
    await again
    expect(shown()).toBe(frames[0])
    const words = frames[0]!.heard.map((w) => w.type)
    expect(words.filter((w) => w === "end" || w === "start")).toEqual(["end", "start"])
})

it("sends file and grant to the spare before it is ready", async () => {
    const beside = page()
    await beside.first("one")
    const file = { source: "oj-editor", type: "file", file: "chapter.tsx" }
    const grant = { source: "oj-site", type: "grant" }
    const shader = { source: "oj-editor", type: "shader" }
    answers.first = (f) => {
        beside.post(file, true)
        beside.post(grant, true)
        beside.post(shader)
        f.tell("empty", { apart: true })
    }
    await beside.swap("two")
    expect(frames[0]!.messages).toEqual([file, grant, shader])
    expect(shown().messages).toEqual([file, grant])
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
    expect(() => new Function("canvas", "manifest", "startGame", "engine", besideFrame("https://page.example"))).not.toThrow()
})
