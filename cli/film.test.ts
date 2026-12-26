import { describe, expect, it } from "vitest"
import { FilmedGame, wav } from "./film.mjs"

/** A filmed game over a page that only counts: `took` lists every call that moved its clock. */
function filmed(options: { fps?: number, from?: number, to?: number } = {}) {
    const took: string[] = [], pictures: string[] = []
    const browser = {
        console: [], listeners: new Set(),
        eval: async (code: string) => { const m = /__ojFilm\.(\w+)\((\d*)\)/.exec(code); if (m) took.push(m[1] + m[2]); return 0 },
        send: async () => ({ data: String(pictures.length) }),
    }
    const game = new FilmedGame({ root: "/", browser, server: {}, manifest: {}, say: () => {} } as any, { fps: 50, picture: async (jpeg: string) => { pictures.push(jpeg) }, ...options } as any)
    game.frozen = true
    return { game, took, pictures }
}

describe("a filmed game", () => {
    it("films a wait frame by frame", async () => {
        const { game, took, pictures } = filmed()
        await game.wait(100)
        expect(took).toEqual(Array(5).fill("step"))
        expect(pictures).toHaveLength(5)
        expect([game.at, game.kept]).toEqual([5, 5])
    })

    it("leaves what is cut out of the film and out of its time, and films on after one that fails", async () => {
        const { game, took } = filmed()
        await game.cut(() => game.wait(2000))
        expect(took).toEqual(["skip60", "skip40"])
        expect([game.at, game.kept]).toEqual([0, 0])
        await expect(game.cut(async () => { throw new Error("no") })).rejects.toThrow("no")
        await game.step()
        expect(game.kept).toBe(1)
    })

    it("runs up to --from without filming and stops the script at --to", async () => {
        const { game, took } = filmed({ from: 0.1, to: 0.2 })
        await expect(game.wait(10_000)).rejects.toThrow()
        expect(took).toEqual(["skip5", ...Array(5).fill("step")])
        expect([game.at, game.kept]).toEqual([10, 5])
    })

    it("looks once a frame for what a script waits for, and gives up on both clocks", async () => {
        const { game, took } = filmed()
        let looks = 0
        expect(await game.until(async () => ++looks === 4 && "there")).toBe("there")
        expect(took).toHaveLength(3)
        await expect(game.until(async () => false, { timeoutMs: 100, what: "nothing" })).rejects.toThrow("waited 0.1s for nothing")
        expect(took.length).toBeGreaterThanOrEqual(8)
    })
})

describe("a film's sound file", () => {
    it("is 16-bit stereo at 48000", () => {
        const file = wav(Buffer.from([1, 2, 3, 4]))
        expect(file.toString("ascii", 0, 4) + file.toString("ascii", 8, 12)).toBe("RIFFWAVE")
        expect([file.readUInt16LE(22), file.readUInt32LE(24), file.readUInt16LE(34), file.readUInt32LE(40), file.length]).toEqual([2, 48000, 16, 4, 48])
    })
})
