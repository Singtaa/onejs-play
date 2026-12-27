/**
 * `ojplay film [script]`: a cart as a video, every frame of it, with its sound.
 *
 * A recording of the screen drops what the machine is too slow for. Here the cart's clock goes one frame
 * at a time (film-page.mjs), and the next frame waits until this one is kept, so a cart that draws at 10
 * frames a second here still films at 60, and a script plays the same way every time.
 *
 * The script is a test script: `wait`, `press`, `click` and `until` take the cart's time, and every frame
 * that passes meanwhile is a frame of the film. `cart.cut(fn)` leaves out what `fn` does, `--from` and
 * `--to` keep a stretch of the rest, and what is left out runs without being drawn into the film, as
 * fast as the machine goes. ffmpeg makes the file.
 *
 * Exit 0 with a film, 1 when the cart logged a console error or the script failed, 3 when no frame was
 * filmed (a `--from` after the script's end).
 */
import fs from "node:fs"
import path from "node:path"
import { spawn, spawnSync } from "node:child_process"
import { Game, loadScript, runScript, start as startGame, stop } from "./run.mjs"
import { filmScript } from "./film-page.mjs"

/** The film's size when neither --window nor the script names one. */
export const FILM_WINDOW = [1920, 1080]

const RATE = 48000

/** Thrown out of a script's step once `--to` is reached. */
class Done extends Error {}

/**
 * The game a film's script drives: as run.mjs's, on the film's clock once it is frozen. `picture(jpeg)`
 * is handed each frame, base64, and awaited, which is what holds the cart back.
 */
export class FilmedGame extends Game {
    constructor(parts, { fps, from = 0, to = Infinity, picture }) {
        super(parts)
        this.fps = fps
        this.first = Math.round(from * fps)
        this.last = to === Infinity ? Infinity : Math.round(to * fps)
        this.picture = picture
        this.frozen = false
        this.cutting = 0
        /** Frames of the script's own time so far, what it cut left out. */
        this.at = 0
        this.kept = 0
    }

    async begin() {
        await this.ready()
        await this.eval(`__ojFilm.freeze(${this.fps})`)
        this.frozen = true
        // From its first frame again, with everything it loads already here.
        await this.cut(() => this.reload())
        // The screen still shows the cart from before until the new one's next frame is drawn.
        await this.cut(() => this.step())
    }

    async step(count = 1) {
        for (let left = count; left > 0;) {
            const cut = this.cutting > 0
            if (!cut && this.at >= this.last) throw new Done()
            const unseen = cut ? left : Math.min(left, this.first - this.at)
            if (unseen > 0) {
                // In pieces, so that one call never outlasts the time the page has to answer.
                const some = Math.min(unseen, 60)
                await this.eval(`__ojFilm.skip(${some})`)
                if (!cut) this.at += some
                left -= some
                continue
            }
            await this.eval("__ojFilm.step()")
            const { data } = await this.browser.send("Page.captureScreenshot", { format: "jpeg", quality: 98 })
            await this.picture(data)
            this.at++
            this.kept++
            left--
        }
    }

    async cut(fn) {
        this.cutting++
        try { return await fn() } finally { this.cutting-- }
    }

    wait(ms) {
        return this.frozen ? this.step(Math.max(1, Math.round(ms * this.fps / 1000))) : super.wait(ms)
    }

    /** As the game's, looking once a frame. What the cart loads takes real time, so both clocks have to run out. */
    async until(predicate, options = {}) {
        if (!this.frozen) return super.until(predicate, options)
        const { timeoutMs = 10000, what = "the condition" } = options
        const end = Date.now() + timeoutMs
        for (let frames = 0; ; frames++) {
            const value = await predicate()
            if (value) return value
            if (frames * 1000 / this.fps >= timeoutMs && Date.now() >= end) throw new Error(`waited ${timeoutMs / 1000}s for ${what}`)
            await this.step()
        }
    }
}

/** 16-bit stereo samples as a WAV file's bytes. */
export function wav(samples, rate = RATE) {
    const head = Buffer.alloc(44)
    head.write("RIFF", 0)
    head.writeUInt32LE(36 + samples.length, 4)
    head.write("WAVEfmt ", 8)
    head.writeUInt32LE(16, 16)
    head.writeUInt16LE(1, 20)
    head.writeUInt16LE(2, 22)
    head.writeUInt32LE(rate, 24)
    head.writeUInt32LE(rate * 4, 28)
    head.writeUInt16LE(4, 32)
    head.writeUInt16LE(16, 34)
    head.write("data", 36)
    head.writeUInt32LE(samples.length, 40)
    return Buffer.concat([head, samples])
}

/** An ffmpeg that takes JPEG frames and writes `file`. `add` resolves when it wants the next one. */
function encoder(file, fps) {
    const ffmpeg = spawn("ffmpeg", ["-y", "-loglevel", "error", "-f", "image2pipe", "-c:v", "mjpeg", "-framerate", String(fps), "-i", "-",
        "-vf", "scale=out_color_matrix=bt709:out_range=tv", "-c:v", "libx264", "-preset", "fast", "-crf", "14", "-pix_fmt", "yuv420p",
        "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", file], { stdio: ["pipe", "ignore", "pipe"] })
    let said = "", over = null
    ffmpeg.stderr.on("data", (text) => { said += text })
    const ended = new Promise((resolve) => ffmpeg.on("close", (code) => { over = code; resolve(code) }))
    // Its end is told by `ended`; a pipe that broke is the same news.
    ffmpeg.stdin.on("error", () => {})
    return {
        async add(jpeg) {
            if (over !== null) throw new Error(`ffmpeg stopped (${over}): ${said.trim()}`)
            if (!ffmpeg.stdin.write(Buffer.from(jpeg, "base64"))) await Promise.race([new Promise((r) => ffmpeg.stdin.once("drain", r)), ended])
        },
        async end() {
            ffmpeg.stdin.end()
            const code = await ended
            if (code !== 0) throw new Error(`ffmpeg could not make the film (${code}): ${said.trim()}`)
        },
    }
}

/**
 * Runs the command. `start` is run.mjs's, replaceable for a test. Resolves to the exit code.
 *
 * @param {string} root
 * @param {{ script?: string, seconds?: number, from?: number, to?: number, fps?: number, minutes?: number, out?: string, say?: (line: string) => void, start?: (root: string, options: object) => Promise<any>, options?: any }} [options]
 * @returns {Promise<number>}
 */
export async function film(root, { script, seconds = 5, from = 0, to = Infinity, fps = 60, minutes = 5, out = ".oj/film.mp4", say = () => {}, start = startGame, options = {} } = {}) {
    if (!(fps >= 1 && fps <= 240)) throw new Error(`--fps takes 1 to 240 frames a second, not ${fps}`)
    if (!(to > from)) throw new Error(`--to is a second after --from: ${to} is not after ${from}`)
    if (script && !fs.existsSync(path.resolve(root, script))) throw new Error(`no script at ${path.resolve(root, script)}`)
    if (spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).error) throw new Error("ojplay film makes the file with ffmpeg, which is not on this machine's PATH: brew install ffmpeg, winget install ffmpeg, or apt install ffmpeg")
    const size = options.window ?? (script ? (await loadScript(script, root)).window : undefined) ?? FILM_WINDOW
    // The file's colour is kept for every two by two pixels.
    if (size.some((v) => v % 2 !== 0)) throw new Error(`a film's sides are even numbers of pixels, not ${size.join(" by ")}`)

    const file = path.resolve(root, out), picture = path.join(root, ".oj", "film-picture.mp4"), sound = path.join(root, ".oj", "film-sound.wav")
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.mkdirSync(path.dirname(picture), { recursive: true })

    const video = encoder(picture, fps)
    let game = null
    let signalled = null, onSignal
    const interrupted = new Promise((resolve) => {
        onSignal = (signal) => { signalled = signal; resolve() }
        process.once("SIGINT", onSignal)
        process.once("SIGTERM", onSignal)
    })
    try {
        game = await start(root, { ...options, window: size, gpu: true, say, first: filmScript({ minutes }), make: (parts) => new FilmedGame(parts, { fps, from, to, picture: (jpeg) => video.add(jpeg) }) })
        const play = (async () => {
            await game.begin()
            const began = Date.now()
            try {
                if (script) await runScript(script, game)
                else await game.wait(seconds * 1000)
            } catch (error) {
                if (!(error instanceof Done)) throw error
            }
            return Date.now() - began
        })()
        play.catch(() => {})
        const took = await Promise.race([play, interrupted])
        if (signalled !== null) { say(`interrupted by ${signalled}`); return 1 }
        await video.end()
        if (game.kept === 0) { say(`no frame was filmed: the script ended after ${(game.at / fps).toFixed(1)} s, and --from is ${from}`); return 3 }

        const samples = await game.eval("__ojFilm.listen()")
        if (samples > 0) {
            const parts = []
            for (let i = 0; i < samples; i += RATE * 10) parts.push(Buffer.from(await game.eval(`__ojFilm.samples(${i}, ${RATE * 10})`), "base64"))
            fs.writeFileSync(sound, wav(Buffer.concat(parts)))
        }
        const made = spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-i", picture, ...(samples > 0 ? ["-i", sound, "-c:a", "aac", "-b:a", "192k"] : []), "-c:v", "copy", "-movflags", "+faststart", file], { encoding: "utf8" })
        if (made.status !== 0) throw new Error(`ffmpeg could not write ${out}: ${made.stderr.trim()}`)
        say(`${path.relative(root, file)}: ${game.kept} frames, ${(game.kept / fps).toFixed(1)} s at ${size.join("x")}, ${samples > 0 ? "with sound" : "silent"}, filmed in ${(took / 1000).toFixed(0)} s`)
        if (game.errors.length > 0) {
            say(`${game.errors.length} console error(s):`)
            for (const e of game.errors.slice(0, 10)) console.error("  " + e)
            return 1
        }
        return 0
    } finally {
        process.off("SIGINT", onSignal)
        process.off("SIGTERM", onSignal)
        await video.end().catch(() => {})
        for (const part of [picture, sound]) fs.rmSync(part, { force: true })
        if (game !== null) {
            const line = (await stop(game)).line()
            if (line !== null) say(line)
        }
    }
}
