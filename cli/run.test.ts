import { afterEach, describe, expect, it, vi } from "vitest"
import fs from "node:fs"
import path from "node:path"
import { makeTemp } from "./temp.mjs"

/*
 * start() with the network and Chrome replaced: what it must close when a step
 * after the launch fails. Its own file because vi.mock replaces the module for
 * every test in the file.
 */
const fake = vi.hoisted(() => ({
    server: { url: "http://127.0.0.1:1/", close: vi.fn(), pageAskedAt: () => null },
    browser: { countFrames: vi.fn(), navigate: vi.fn(), close: vi.fn(), listeners: new Set() },
}))

vi.mock("./local.mjs", async (original) => ({
    ...await original<typeof import("./local.mjs")>(),
    ensureRuntime: vi.fn(async () => "/runtime"),
    serve: vi.fn(async () => fake.server),
}))

vi.mock("./chrome.mjs", async (original) => ({
    ...await original<typeof import("./chrome.mjs")>(),
    launch: vi.fn(async () => fake.browser),
}))

const { start, loadScript, Game, readExpression, findExpression } = await import("./run.mjs")

const STARTER = path.resolve(import.meta.dirname, "../examples/starter")

describe("starting a game", () => {
    // Seen as "CDP Page.navigate did not answer in 30s": the run exited 1 and
    // left headless Chrome running, with its profile, for good.
    it("closes the browser and the server when the page does not load", async () => {
        fake.browser.navigate.mockRejectedValueOnce(new Error("CDP Page.navigate did not answer in 30s"))
        await expect(start(STARTER, { runtime: "1.0.51" })).rejects.toThrow(/Page.navigate did not answer in 30s; Chrome never asked the local server for the page/)
        expect(fake.browser.close).toHaveBeenCalledOnce()
        expect(fake.server.close).toHaveBeenCalledOnce()
    })
})

describe("a kept browser profile", () => {
    it("is refused without a fixed port, before anything starts", async () => {
        const { launch } = await import("./chrome.mjs")
        await expect(start(STARTER, { runtime: "1.0.51", profile: "/tmp/kept" })).rejects.toThrow(/a kept browser profile needs a fixed port/)
        expect(launch).not.toHaveBeenCalledWith(expect.objectContaining({ profile: "/tmp/kept" }))
    })

    it("reaches launch with a fixed port", async () => {
        const { launch } = await import("./chrome.mjs")
        await start(STARTER, { runtime: "1.0.51", profile: "/tmp/kept", port: 5170 }).catch(() => {})
        expect(launch).toHaveBeenCalledWith(expect.objectContaining({ profile: "/tmp/kept" }))
    })
})

describe("a navigate that failed", () => {
    it("says whether the page was ever asked for, and when it was answered", async () => {
        const { pageRequestSaid } = await import("./run.mjs")
        expect(pageRequestSaid(null, 1000)).toBe("Chrome never asked the local server for the page")
        expect(pageRequestSaid(1400, 1000)).toBe("the local server answered the page 0.4 s after the navigate, and Chrome did not commit it")
    })
})

// A capture costs about eleven of the cart's frames, and a frame on software
// drawing costs its pixels: on windows-latest the occlusion fixture took 38 to
// 164 s at 960x540 against the sweep's 180 s. A playtest can ask for less.
describe("a playtest's window", () => {
    const dirs: string[] = []
    afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })
    const script = (source: string) => {
        const dir = makeTemp("oj-playtest-window-")
        dirs.push(dir)
        fs.writeFileSync(path.join(dir, "t.playtest.mjs"), source)
        return { dir, file: "t.playtest.mjs" }
    }

    it("is the [width, height] its script exports, and none when it exports none", async () => {
        const asked = script("export const window = [480, 270]\nexport default async function () {}\n")
        expect((await loadScript(asked.file, asked.dir)).window).toEqual([480, 270])
        const plain = script("export default async function () {}\n")
        expect((await loadScript(plain.file, plain.dir)).window).toBeUndefined()
    })

    it("refuses a window that is not two whole sizes above 0, before a browser starts", async () => {
        for (const bad of ["[480]", "[480, 0]", "[480.5, 270]", "\"480,270\""]) {
            const s = script(`export const window = ${bad}\nexport default async function () {}\n`)
            await expect(loadScript(s.file, s.dir)).rejects.toThrow("t.playtest.mjs's window must be [width, height] in CSS pixels")
        }
    })
})

describe("the text on screen", () => {
    type Element = { __csType: string, text?: string, childCount: number, hierarchy: { ElementAt(i: number): Element }, worldBound: object }
    const el = (type: string, text: string | undefined, children: Element[] = [], height = 20): Element =>
        ({ __csType: type, text, childCount: children.length, hierarchy: { ElementAt: (i) => children[i]! }, worldBound: { x: 1, y: 2, width: 30, height } })
    const inside = (depth: number, leaf: Element) => {
        let at = leaf
        for (let i = 0; i < depth; i++) at = el("VisualElement", undefined, [at])
        return at
    }
    const ask = (root: Element, expression: string) => {
        ;(globalThis as any).__root = root
        return JSON.parse((0, eval)(expression))
    }
    afterEach(() => { delete (globalThis as any).__root })

    it("is read and found however deep it is", () => {
        const root = inside(60, el("Label", "Save"))
        expect(ask(root, readExpression())).toEqual(["Save"])
        expect(ask(root, findExpression({ text: "Save" }))).toEqual({ x: 1, y: 2, width: 30, height: 20 })
    })

    it("is in screen order, and find takes the first that has been laid out", () => {
        const root = el("VisualElement", undefined, [el("Label", "HP 1", [], 0), inside(3, el("TextElement", "HP 2")), el("Button", "HP 3"), el("Image", "HP 4")])
        expect(ask(root, readExpression())).toEqual(["HP 1", "HP 2", "HP 3"])
        ;(root.hierarchy.ElementAt(2) as any).worldBound = { x: 9, y: 9, width: 9, height: 9 }
        expect(ask(root, findExpression({ source: "^hp", flags: "i" }))).toEqual({ x: 1, y: 2, width: 30, height: 20 })
        expect(ask(root, findExpression({ text: "HP" }))).toBeNull()
    })
})

// The cart reads the pointer once a frame. Here a frame begins only every
// third time the driver asks which one it is, as on a busy machine.
describe("a scripted pointer", () => {
    const driven = () => {
        let asked = 0
        const sent: { type: string, frame: number }[] = []
        const frame = () => Math.floor(asked / 3)
        const browser = { listeners: new Set(), eval: async () => { asked++; return frame() }, mouse: async (type: string) => { sent.push({ type, frame: frame() }) } }
        return { sent, game: new Game({ root: ".", browser, server: {}, manifest: {}, say: () => {} } as any) }
    }
    const frameOf = (sent: { type: string, frame: number }[], type: string) => sent.find((s) => s.type === type)!.frame

    it("gives a drag's press a frame of its own, before the first move", async () => {
        const { game, sent } = driven()
        await game.drag(0, 0, 80, 0, 2)
        const press = sent.findIndex((s) => s.type === "mousePressed")
        expect(sent[press + 1]!.type).toBe("mouseMoved")
        expect(sent[press + 1]!.frame).toBeGreaterThan(sent[press]!.frame)
    })

    it("gives a click's press and release a frame each", async () => {
        const { game, sent } = driven()
        await game.click(5, 5)
        expect(frameOf(sent, "mouseReleased")).toBeGreaterThan(frameOf(sent, "mousePressed"))
    })
})

describe("waiting for a frame", () => {
    it("goes on when a press restarted the cart and its count", async () => {
        const counts = [500, 500, NaN, 2]
        const browser = { listeners: new Set(), eval: async () => counts.length > 1 ? counts.shift() : counts[0], mouse: async () => {} }
        const game = new Game({ root: ".", browser, server: {}, manifest: {}, say: () => {} } as any)
        await game.pointerEdge("mouseReleased", 1, 1)
        expect(counts).toEqual([2])
    })

    const counting = (counts: number[]) => {
        const browser = { listeners: new Set(), eval: async () => counts.length > 1 ? counts.shift() : counts[0], mouse: async () => {} }
        return new Game({ root: ".", browser, server: {}, manifest: {}, say: () => {} } as any)
    }

    it("waits out every frame a script asks for, not only the next one", async () => {
        const counts = [4, 4, 5, 6, 7, 8, 9]
        const game = counting(counts)
        await game.frameAfter(await game.frame() + 3)
        expect(counts).toEqual([9])
    })

    it("goes on when the cart restarts while it waits", async () => {
        const counts = [500, 501, NaN, 1, 2]
        const game = counting(counts)
        await game.frameAfter(await game.frame() + 3)
        expect(counts).toEqual([2])
    })
})
