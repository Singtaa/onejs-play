import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { makeTemp } from "./temp.mjs"

/**
 * `ojplay film` over a cart that shows its own frame number (fixtures/film), read back out of the video: every
 * frame one after the last, what the script cut left out and nothing else, and each tick heard in the frame that
 * played it. Needs Chrome, the network and ffmpeg.
 */
const ROOT = path.resolve(import.meta.dirname, "..")
const FIXTURE = path.join(ROOT, "cli", "fixtures", "film")
const WIDTH = 416, HEIGHT = 240, STRIPES = 13, FPS = 60, RATE = 48000

const ffmpeg = (args: string[]) => spawnSync("ffmpeg", ["-loglevel", "error", ...args], { maxBuffer: 1 << 30 })
const missing = ffmpeg(["-version"]).error !== undefined

function film(out: string, ...more: string[]) {
    const run = spawnSync(process.execPath, [path.join(ROOT, "cli", "oj.mjs"), "film", "film.playtest.mjs", "--root", FIXTURE, "--out", out, ...more], { encoding: "utf8", timeout: 170_000 })
    return { code: run.status, said: run.stdout + run.stderr }
}

/** The number each picture shows, and whether its key was down. */
function pictures(file: string) {
    const raw = ffmpeg(["-i", file, "-f", "rawvideo", "-pix_fmt", "gray", "-"]).stdout as Buffer
    const size = WIDTH * HEIGHT
    return Array.from({ length: raw.length / size }, (_, n) => {
        const bits = Array.from({ length: STRIPES }, (_, i) => raw[n * size + (HEIGHT >> 1) * WIDTH + Math.floor((i + 0.5) * WIDTH / STRIPES)] > 128)
        return { frame: bits.slice(0, STRIPES - 1).reduce((sum, on, i) => sum + (on ? 1 << i : 0), 0), down: bits[STRIPES - 1] }
    })
}

/** The seconds at which something begins to be heard. */
function ticks(file: string) {
    const raw = ffmpeg(["-i", file, "-f", "s16le", "-ac", "1", "-ar", String(RATE), "-"]).stdout as Buffer
    const at: number[] = []
    let quiet = RATE
    for (let i = 0; i < raw.length / 2; i++) {
        if (Math.abs(raw.readInt16LE(i * 2)) < 3000) { quiet++; continue }
        if (quiet > RATE / 100) at.push(i / RATE)
        quiet = 0
    }
    return at
}

describe.skipIf(missing)("ojplay film", () => {
    const temp = makeTemp("oj-film-")
    const whole = path.join(temp, "whole.mp4"), piece = path.join(temp, "piece.mp4")
    let first: ReturnType<typeof film>, second: ReturnType<typeof film>
    beforeAll(() => { first = film(whole); second = film(piece, "--from", "0.25", "--to", "0.75") }, 360_000)
    afterAll(() => fs.rmSync(temp, { recursive: true, force: true }))

    it("shows every frame of the cart once, but for the half second the script cut", () => {
        expect(first.code, first.said).toBe(0)
        const shown = pictures(whole).map((p) => p.frame)
        const jumps = shown.slice(1).map((frame, i) => frame - shown[i]).filter((by) => by !== 1)
        expect(jumps, shown.join(" ")).toEqual([31])
        // The first frames, 30, the key's and 30.
        expect(shown.length).toBeGreaterThan(66)
        expect(shown.length).toBeLessThan(76)
    })

    it("takes a key's time from the cart's clock", () => {
        const down = pictures(whole).filter((p) => p.down).length
        expect(down).toBeGreaterThanOrEqual(6)
        expect(down).toBeLessThanOrEqual(8)
    })

    it("sounds in the frame that played it", () => {
        const shown = pictures(whole)
        const played = shown.flatMap(({ frame }, i) => frame > 0 && frame % 30 === 0 ? [i / FPS] : [])
        const heard = ticks(whole)
        expect(heard.length, `heard ${heard}, played ${played}`).toBe(played.length)
        for (const [i, at] of heard.entries()) expect(Math.abs(at - played[i]), `heard ${heard}, played ${played}`).toBeLessThan(1.5 / FPS)
    })

    it("films the same frames again when only a stretch is asked for", () => {
        expect(second.code, second.said).toBe(0)
        expect(pictures(piece)).toEqual(pictures(whole).slice(15, 45))
    })
})

describe("a film that cannot be made", () => {
    it("is refused before a browser starts", () => {
        expect(film("never.mp4", "--from", "5", "--to", "2").code).toBe(1)
        expect(film("never.mp4", "--fps", "900").said).toContain("1 to 240")
        expect(film("never.mp4", "--window", "415,240").said).toContain(missing ? "ffmpeg" : "even numbers")
    })
})
