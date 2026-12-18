import { describe, expect, it } from "vitest"
import zlib from "node:zlib"
import { blankPng, drawingProblems, softwareRenderer } from "./drawing.mjs"
import fs from "node:fs"
import path from "node:path"
import { Game } from "./run.mjs"
import { makeTemp } from "./temp.mjs"

/** A PNG of `width` x `height` from `rows` (each row's pixel bytes), filtered with `filter`, in IDAT chunks of `chunk` bytes. */
function png(width: number, height: number, colour: number, rows: (y: number) => number[], { filter = 0, chunk = 1 << 20 } = {}): Buffer {
    const raw: number[] = []
    for (let y = 0; y < height; y++) raw.push(filter, ...rows(y))
    const deflated = zlib.deflateSync(Buffer.from(raw))
    const block = (type: string, body: Buffer) => {
        const head = Buffer.alloc(8)
        head.writeUInt32BE(body.length, 0)
        head.write(type, 4, "latin1")
        return Buffer.concat([head, body, Buffer.alloc(4)])
    }
    const ihdr = Buffer.alloc(13)
    ihdr.writeUInt32BE(width, 0)
    ihdr.writeUInt32BE(height, 4)
    ihdr[8] = 8
    ihdr[9] = colour
    const idats: Buffer[] = []
    for (let at = 0; at < deflated.length; at += chunk) idats.push(block("IDAT", deflated.subarray(at, at + chunk)))
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), block("IHDR", ihdr), ...idats, block("IEND", Buffer.alloc(0))])
}

const RGBA = 6, RGB = 2

describe("a blank screenshot", () => {
    it("is every pixel transparent black, however filtered and chunked", () => {
        expect(blankPng(png(64, 32, RGBA, () => new Array(64 * 4).fill(0)))).toBe(true)
        // Every filter turns zeros into zeros; only its own byte says which it was.
        expect(blankPng(png(64, 32, RGBA, () => new Array(64 * 4).fill(0), { filter: 4, chunk: 7 }))).toBe(true)
    })

    it("is not one with a single pixel drawn, wherever it is", () => {
        const last = (y: number) => { const row = new Array(64 * 4).fill(0); if (y === 31) row[row.length - 1] = 1; return row }
        expect(blankPng(png(64, 32, RGBA, last))).toBe(false)
        const first = (y: number) => { const row = new Array(64 * 4).fill(0); if (y === 0) row[0] = 9; return row }
        expect(blankPng(png(64, 32, RGBA, first))).toBe(false)
    })

    // A dark game may show one; only a missing context draws nothing at all.
    it("is not an opaque black frame, with or without alpha", () => {
        expect(blankPng(png(8, 8, RGB, () => new Array(8 * 3).fill(0)))).toBe(false)
        expect(blankPng(png(8, 8, RGBA, () => Array.from({ length: 8 * 4 }, (_, i) => i % 4 === 3 ? 255 : 0)))).toBe(false)
    })

    it("is not something that is not a PNG, or is cut short", () => {
        expect(blankPng(Buffer.from("not a png at all, just some text"))).toBe(false)
        const whole = png(64, 32, RGBA, () => new Array(64 * 4).fill(0))
        expect(blankPng(whole.subarray(0, 40))).toBe(false)
    })
})

describe("what says a run did not draw", () => {
    const GPU = "ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)"
    const SWIFT = "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)"

    it("names software renderers, Windows' own fallback among them", () => {
        for (const name of [SWIFT, "llvmpipe (LLVM 15.0.7, 256 bits)", "ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11)"]) expect(softwareRenderer(name)).toBe(true)
        for (const name of [GPU, "ANGLE (NVIDIA, NVIDIA GeForce RTX 3080 Direct3D11 vs_5_0 ps_5_0, D3D11)", null]) expect(softwareRenderer(name)).toBe(false)
    })

    it("is nothing for a GPU run that kept its renderer and its context", () => {
        expect(drawingProblems({ before: GPU, after: GPU, lost: [], gpu: true })).toEqual([])
    })

    it("is a lost context, with what and when", () => {
        expect(drawingProblems({ before: GPU, after: GPU, lost: [{ at: 41250, what: "WebGPU device (GPU connection lost)" }, { at: 50000, what: "WebGL context" }], gpu: true })).toEqual([
            "the page lost its WebGPU device (GPU connection lost) at 41.3 s and 1 more since, so what it showed after that was not drawn",
        ])
        expect(drawingProblems({ before: null, after: null, lost: [{ at: 2100, what: "WebGL context" }] })).toEqual([
            "the page lost its WebGL context at 2.1 s, so what it showed after that was not drawn",
        ])
    })

    it("is a renderer that changed, to another or to none", () => {
        expect(drawingProblems({ before: GPU, after: SWIFT, gpu: true })).toHaveLength(1)
        expect(drawingProblems({ before: GPU, after: SWIFT, gpu: true })[0]).toMatch(/changed during the run, from ANGLE \(Apple.* to ANGLE \(Google/)
        expect(drawingProblems({ before: GPU, after: null, gpu: true })[0]).toMatch(/to none$/)
    })

    it("is software drawing, or none, only when the run asked for the GPU", () => {
        expect(drawingProblems({ before: SWIFT, after: SWIFT, gpu: true })).toEqual([`asked to draw on the GPU, but WebGL drew on ${SWIFT}`])
        expect(drawingProblems({ before: SWIFT, after: SWIFT, gpu: false })).toEqual([])
        expect(drawingProblems({ before: null, after: null, gpu: true })[0]).toMatch(/no WebGL context at the start/)
    })
})

describe("a screenshot a run takes", () => {
    /** A Game whose browser's every screenshot is `picture`. */
    function game(root: string, picture: Buffer) {
        const browser = { listeners: new Set(), screenshot: async (file: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, picture); return file } }
        return new Game({ root, browser, server: {}, manifest: {}, say: () => {} })
    }

    // 168 of these passed in one night: the run stops at the first.
    it("stops the run when it is blank, and keeps the file to look at", async () => {
        const root = makeTemp("oj-shot-")
        try {
            const blank = png(16, 16, RGBA, () => new Array(16 * 4).fill(0))
            await expect(game(root, blank).shot("blank.png")).rejects.toThrow(/blank\.png is blank, every pixel transparent/)
            expect(fs.existsSync(path.join(root, "blank.png"))).toBe(true)
            const drawn = png(16, 16, RGBA, () => new Array(16 * 4).fill(200))
            expect(await game(root, drawn).shot("drawn.png")).toBe(path.join(root, "drawn.png"))
        } finally {
            fs.rmSync(root, { recursive: true, force: true })
        }
    })
})
