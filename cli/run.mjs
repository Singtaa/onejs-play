/**
 * A game running on this machine, and the handle a test script drives it by.
 *
 * `ojplay run` and `ojplay test` share everything up to the point where somebody
 * decides what to do with the running game: a person watches it, a script
 * reads it, clicks it and asserts.
 */
import fs from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { READ_RENDERER, blankPng, drawingProblems } from "./drawing.mjs"
import { build } from "./game.mjs"
import { ensureRuntime, serve, streamingFetcher } from "./local.mjs"
import { unservableAssets } from "./assets.mjs"
import { launch } from "./chrome.mjs"
import { siteOrigin, version } from "./site.mjs"
import { rowProblemsExpression } from "./rows.mjs"
import { newestSet } from "./pipelines.mjs"
import { Closing } from "./closing.mjs"

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** The browser window a game runs in when the command does not say. */
const DEFAULT_WINDOW = [960, 540]

/**
 * The running game.
 *
 * Positions are stage pixels, which are CSS pixels of the page: the stage is
 * the window, so a point a game lays something out at is the point to click.
 */
export class Game {
    constructor({ root, browser, server, manifest, gpu = false, say }) {
        this.root = root
        this.gpu = gpu
        /** The renderer WebGL drew on once the game started, or undefined before noteRenderer(). */
        this.renderer = undefined
        this.browser = browser
        this.server = server
        this.manifest = manifest
        this.say = say
        /**
         * Console lines that are errors, every one. A typo on a C# member
         * reaches the console only as `Property not found`, so nothing here
         * filters that text: `read()`, `rowProblems()` and `stage()` probe no
         * optional members, and a probe that ever does must scope its
         * suppression to itself, as Tools/playtest does.
         */
        this.errors = []
        browser.listeners.add((line) => {
            if (line.level === "error") this.errors.push(line.text)
        })
    }

    /** Every console line so far. */
    get console() {
        return this.browser.console
    }

    /**
     * Waits for the container to report the game started and for its first
     * frames to run, or throws what went wrong. A start is given as long as it
     * keeps moving (the page's status line or the files it has received
     * change) and fails once nothing has moved for `timeoutMs`, or at `capMs`
     * whatever it is doing; either failure says where the page had got to.
     * A fixed 60 s used to race a start slowed by load: about 2 runs in 140
     * gave up with "did not start within 60s" and nothing else (9 Dec 2026).
     */
    async ready(timeoutMs = 60000, { capMs = Math.max(timeoutMs, 150000) } = {}) {
        const began = Date.now()
        const look = Math.min(1000, timeoutMs / 4)
        let moved = began
        let lastLook = 0
        let seen
        let state = null
        for (;;) {
            const line = this.browser.console.find((l) => l.text.startsWith("[oj-local] "))
            if (line) {
                this.browser.console.splice(this.browser.console.indexOf(line), 1)
                if (line.text.startsWith("[oj-local] ready")) {
                    // Ready means mounted; the tree is laid out and drawn on
                    // the frames after. Two of them, so a script's first look
                    // at a position or a label sees what a player would, even
                    // on a machine slow enough to stretch the first frame.
                    await this.frameAfter((await this.frame()) + 1)
                    return Number(line.text.split(" ")[2])
                }
                throw new Error(line.text.slice("[oj-local] error ".length))
            }
            const now = Date.now()
            if (now - lastLook >= look) {
                lastLook = now
                state = await this.startState()
                const sent = this.server.runtimeSent?.() ?? 0
                const key = state.shown === undefined ? `|||${sent}` : `${state.shown}|${state.files.length}|${sent}`
                if (key !== null && key !== seen) { seen = key; moved = now }
            }
            if (now - began >= capMs) throw new Error(`the cart did not start within ${capMs / 1000} s: ${startSaid(state)}`)
            if (now - moved >= timeoutMs) throw new Error(`the cart did not start: nothing moved for ${timeoutMs / 1000} s; ${startSaid(state)}`)
            await sleep(100)
        }
    }

    /**
     * Where the page's start is: the line it shows (loading runtime N%,
     * starting, an error), whether the container has installed __ojPlay, and
     * when each container file finished arriving, so a slow start is read
     * rather than guessed at. `{ error }` when the page does not answer.
     */
    async startState() {
        try {
            return JSON.parse(await this.browser.eval(`JSON.stringify((() => {
                const shown = document.getElementById("s")
                return {
                    shown: shown ? shown.textContent : "(status gone)",
                    at: performance.now() / 1000,
                    ojPlay: typeof globalThis.__ojPlay,
                    files: performance.getEntriesByType("resource")
                        .filter((r) => r.name.includes("/runtime/") || r.name.includes("/bundle.js"))
                        .map((r) => r.name.split("/").pop().split("?")[0] + " " + (r.responseEnd / 1000).toFixed(1) + " s"),
                }
            })())`))
        } catch (error) {
            return { error: error.message }
        }
    }

    /** Rebuilds the folder and swaps the new bundle in, leaving the container up. Resolves to the swap time in ms. */
    async reload() {
        const built = await build(this.root)
        this.server.bundle = built.code
        await this.browser.eval("__ojLocal.reload()")
        return this.ready(15000)
    }

    /** Evaluates in the game's page. `__root`, `__ojPlay` and `CS` are there. */
    eval(expression) {
        return this.browser.eval(expression)
    }

    /**
     * The text on screen, top to bottom: what a player reads. Each element
     * with text contributes one line.
     */
    async read() {
        const out = await this.eval(`(() => {
            const lines = []
            // Only elements that carry text are asked for it: reading .text
            // on a plain VisualElement makes the CS proxy log a probe error.
            const textual = (el) => { try { return /Text|Label|Button/.test(String(el.__csType)) } catch { return false } }
            const walk = (el, d) => {
                if (!el || d > 16) return
                try { if (textual(el) && typeof el.text === "string" && el.text.length) lines.push(el.text) } catch {}
                let n = 0
                try { n = el.childCount || 0 } catch {}
                for (let i = 0; i < n; i++) { try { walk(el.hierarchy.ElementAt(i), d + 1) } catch {} }
            }
            walk(globalThis.__root, 0)
            return JSON.stringify(lines)
        })()`)
        return JSON.parse(out)
    }

    /**
     * Where `match` is on screen: `{ x, y, width, height }` in stage pixels,
     * the rectangle of the first element in screen order whose text is
     * `match` (a string, exactly, or a RegExp). Its middle is the point to
     * click. Waits until such an element has been laid out, and throws after
     * `timeoutMs`.
     *
     * An element is laid out on a frame after it mounts, and its worldBound
     * reads 0, 0 until then. A test that read five nameplates as they
     * appeared got that one point for all five and concluded element
     * positions could not be trusted (Ghost Hunt test, 5 Oct 2026).
     */
    async find(match, { timeoutMs = 10000 } = {}) {
        const spec = match instanceof RegExp ? { source: match.source, flags: match.flags } : { text: String(match) }
        const what = `${match instanceof RegExp ? match : JSON.stringify(match)} on screen`
        return this.until(async () => JSON.parse(await this.eval(findExpression(spec))), { timeoutMs, every: 50, what })
    }

    /**
     * Rows whose children's visible parts do not line up within `tolerance`
     * pixels, or sit closer than `minGap` pixels (see rows.mjs). Empty when
     * every row is fine.
     */
    async rowProblems(options = {}) {
        return JSON.parse(await this.eval(rowProblemsExpression(options)))
    }

    /** The stage the game sees: `{ width, height }`, the window in CSS pixels. */
    async stage() {
        return JSON.parse(await this.eval("JSON.stringify(__ojPlay.runtime.oj.stage)"))
    }

    async move(x, y, steps = 6) {
        const to = { x, y }
        const from = this.pointer ?? to
        for (let i = 1; i <= steps; i++) {
            await this.browser.mouse("mouseMoved", from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps)
            await sleep(16)
        }
        this.pointer = to
    }

    /** Presses and releases at a stage point. */
    async click(x, y) {
        const p = { x, y }
        await this.browser.mouse("mouseMoved", p.x, p.y)
        await this.browser.mouse("mousePressed", p.x, p.y)
        await sleep(70)
        await this.browser.mouse("mouseReleased", p.x, p.y)
        this.pointer = p
    }

    /** Presses a stage point, drags to another over `steps` moves, releases. */
    async drag(x1, y1, x2, y2, steps = 8) {
        const a = { x: x1, y: y1 }
        const b = { x: x2, y: y2 }
        await this.browser.mouse("mouseMoved", a.x, a.y)
        await this.browser.mouse("mousePressed", a.x, a.y)
        this.browser.down = true
        for (let i = 1; i <= steps; i++) {
            await this.browser.mouse("mouseMoved", a.x + ((b.x - a.x) * i) / steps, a.y + ((b.y - a.y) * i) / steps)
            await sleep(30)
        }
        this.browser.down = false
        await this.browser.mouse("mouseReleased", b.x, b.y)
        this.pointer = b
    }

    /** The container's frame counter: how many frames the game has run. */
    async frame() {
        return Number(await this.eval("__ojPlay.runtime.oj.time.frame"))
    }

    /**
     * Waits until the container has begun a frame after `frame`, which is when
     * input sent before now has reached the game: the container applies input
     * at frame boundaries, and a frame's callbacks see exactly what arrived
     * since the previous one.
     */
    async frameAfter(frame, timeoutMs = 15000) {
        return this.until(async () => (await this.frame()) > frame, {
            timeoutMs, every: 5, what: `the cart to run a frame after frame ${frame}`,
        })
    }

    /**
     * Sends one key edge and waits for a frame to take it.
     *
     * A frame only knows which keys went down since the last one, not in what
     * order, so a game reading keys in a frame loop sees two presses that
     * share a frame in the order its loop happens to check them. A player at
     * any usable frame rate never lands two keystrokes in one frame, but a
     * script can, easily: right after start the container runs one frame
     * that lasts seconds, and Wordie's playtest typed CRANE into it and
     * submitted ACENR (#3). Waiting here makes every press its own, whatever
     * the frame rate.
     */
    async keyEdge(type, code) {
        const before = await this.frame()
        await this.browser.key(type, code)
        await this.frameAfter(before)
    }

    /**
     * Presses a key by DOM code (KeyA, Space, ArrowLeft, Enter), holds it at
     * least `holdMs`, and releases it. Resolves once the game has seen both
     * edges, each in a frame of its own.
     */
    async press(code, holdMs = 90) {
        await this.keyEdge("keyDown", code)
        await sleep(holdMs)
        await this.keyEdge("keyUp", code)
    }

    /** Holds a key down until `release` is called. Both edges wait for a frame, as `press` does. */
    async hold(code) {
        await this.keyEdge("keyDown", code)
        return () => this.keyEdge("keyUp", code)
    }

    /** Types a string, one key per character; letters, digits and space only. */
    async type(text) {
        for (const ch of text) {
            const code = ch === " " ? "Space" : /[a-z]/i.test(ch) ? `Key${ch.toUpperCase()}` : /\d/.test(ch) ? `Digit${ch}` : null
            if (code === null) throw new Error(`type() cannot press "${ch}"; use press() with a DOM code`)
            await this.press(code, 40)
            await sleep(30)
        }
    }

    wait(ms) {
        return sleep(ms)
    }

    /** Waits until `predicate()` resolves truthy, polling; throws with `what` after `timeoutMs`. */
    async until(predicate, { timeoutMs = 10000, what = "the condition", every = 100 } = {}) {
        const end = Date.now() + timeoutMs
        while (Date.now() < end) {
            const value = await predicate()
            if (value) return value
            await sleep(every)
        }
        throw new Error(`waited ${timeoutMs / 1000}s for ${what}`)
    }

    /** A screenshot of the page, PNG, written to `file` (default under .oj/). */
    async shot(file = path.join(".oj", `shot-${Date.now()}.png`)) {
        const written = await this.browser.screenshot(path.resolve(this.root, file))
        // The first blank one ends the run: past it, every still is a lie (#17).
        if (blankPng(fs.readFileSync(written))) throw new Error(`the screenshot ${written} is blank, every pixel transparent: the page drew nothing into it`)
        return written
    }

    /** Reads the renderer WebGL draws on, once the game has started, and says it. */
    async noteRenderer() {
        this.renderer = await this.browser.eval(READ_RENDERER)
        this.say(`drawing on ${this.renderer ?? "nothing: the page can make no WebGL context"}`)
    }

    /**
     * What says the run did not really draw, as lines (drawing.mjs): a lost
     * context, a renderer that changed since noteRenderer(), or with --gpu a
     * software one.
     */
    async drawingProblems() {
        const lost = await this.browser.eval("globalThis.__ojContextLost ?? []")
        if (this.renderer === undefined) return drawingProblems({ before: null, lost })
        const after = await this.browser.eval(READ_RENDERER)
        return drawingProblems({ before: this.renderer, after, lost, gpu: this.gpu })
    }
}

/**
 * The page expression `find` polls: the rectangle of the first laid out
 * element, in the order `read()` walks, whose text matches, or null.
 * `spec` is `{ text }` or a RegExp's `{ source, flags }`.
 */
function findExpression(spec) {
    return `(() => {
        const spec = ${JSON.stringify(spec)}
        const re = spec.source === undefined ? null : new RegExp(spec.source, spec.flags)
        const hit = (t) => re ? re.test(t) : t === spec.text
        const textual = (el) => { try { return /Text|Label|Button/.test(String(el.__csType)) } catch { return false } }
        let found = null
        const walk = (el, d) => {
            if (!el || d > 16 || found) return
            try {
                if (textual(el) && typeof el.text === "string" && hit(el.text)) {
                    const b = el.worldBound
                    if (Number.isFinite(b.width) && b.width > 0 && b.height > 0) found = { x: b.x, y: b.y, width: b.width, height: b.height }
                }
            } catch {}
            let n = 0
            try { n = el.childCount || 0 } catch {}
            for (let i = 0; i < n; i++) { try { walk(el.hierarchy.ElementAt(i), d + 1) } catch {} }
        }
        walk(globalThis.__root, 0)
        return JSON.stringify(found)
    })()`
}

/**
 * Builds the folder, fetches the container, serves both and boots a browser.
 * Resolves to a started Game; the caller closes it. `light` gives the page a
 * light host, for `ojplay bake`. `profile` is a browser profile folder to
 * keep across runs (launch), and needs a fixed `port`: a page's storage
 * belongs to its origin, which port 0 makes new every run.
 */
export async function start(root, { headless = true, gpu = false, window: size, runtime: pinned, light = false, port = 0, profile = null, say = () => {} } = {}) {
    if (profile !== null && port === 0) throw new Error("a kept browser profile needs a fixed port: what a page stores belongs to its origin, and port 0 gives it a new one every run")
    const built = await build(root)
    say(`built ${built.entry}: ${(built.code.length / 1024).toFixed(1)} KB`)
    for (const w of built.warnings) say(`warning: ${w}`)
    // Files that would sit on the site unreachable. A warning, not a failure:
    // one nothing asks for costs nothing live, and one something does ask for
    // fails the run as a 404, with the same reason printed beside it.
    for (const problem of unservableAssets(root)) say(`warning: ${problem}`)

    const site = siteOrigin()
    const runtimeVersion = pinned ?? (await version()).runtime
    const runtime = await ensureRuntime(site, runtimeVersion, say)
    say(`runtime ${runtimeVersion}`)

    const manifest = { name: built.manifest.name ?? path.basename(root), runtime: runtimeVersion }
    // On a real GPU the container records the game's pipeline set, and is
    // served the newest one kept here (pipelines.mjs). SwiftShader's would be
    // a software adapter's, so a headless run without --gpu records nothing.
    const record = !headless || gpu
    const server = await serve({ runtime, root, manifest, bundle: () => server.bundle, site, port, refused: (reason) => say(`404 ${reason}`), fetchStreaming: streamingFetcher(site, runtimeVersion), light, record, pipelines: (key) => newestSet(root, key) })
    server.bundle = built.code
    server.record = record
    say(`serving ${server.url}`)

    let browser
    try {
        browser = await launch({ headless, gpu, window: size ?? DEFAULT_WINDOW, say, profile })
    } catch (error) {
        server.close()
        throw error
    }
    const game = new Game({ root, browser, server, manifest, gpu, say })
    const navigated = Date.now()
    try {
        await browser.countFrames()
        await browser.watchDrawing()
        await browser.navigate(server.url)
    } catch (error) {
        const page = await browser.describe?.().catch(() => null)
        await stop(game)
        throw new Error(`${error.message}; ${pageRequestSaid(server.pageAskedAt?.() ?? null, navigated)}${page ? `; ${page}` : ""}`, { cause: error })
    }
    return game
}

/** A start's state (Game.startState) as one line for a failure. */
export function startSaid(state) {
    if (state === null) return "the page was not looked at"
    if (state.error !== undefined) return `the page did not answer (${state.error})`
    return `the page says ${JSON.stringify(state.shown)} at ${Number(state.at).toFixed(1)} s, __ojPlay ${state.ojPlay}, files arrived: ${state.files.join(", ") || "none"}`
}

/**
 * Where a navigate that failed got to, from the server's side: the page is
 * answered from memory the moment it is asked for, so "never asked" puts the
 * wait in Chrome, and "answered" puts it in Chrome committing a page it had.
 */
export function pageRequestSaid(askedAt, navigated) {
    if (askedAt === null) return "Chrome never asked the local server for the page"
    return `the local server answered the page ${((askedAt - navigated) / 1000).toFixed(1)} s after the navigate, and Chrome did not commit it`
}

/**
 * Closes a run: Chrome, then the server, each step recorded in `closing`,
 * whose line() says which was slow or did not finish (closing.mjs).
 */
export async function stop(game, closing = new Closing()) {
    await game.browser.close(closing)
    game.server.close()
    return closing
}

/**
 * Watches the folder and swaps a fresh build in on every change, debounced:
 * an editor save is several writes, and a build per write is a queue of
 * stale bundles.
 */
export function watch(root, game, say) {
    let timer = null
    let busy = false
    const trigger = () => {
        clearTimeout(timer)
        timer = setTimeout(async () => {
            if (busy) return trigger()
            busy = true
            try {
                const ms = await game.reload()
                say(`reloaded in ${ms} ms`)
            } catch (error) {
                say(error.lines ? error.lines.join("\n") : `reload failed: ${error.message}`)
            } finally {
                busy = false
            }
        }, 150)
    }
    const watcher = fs.watch(root, { recursive: true }, (_, name) => {
        if (name && (name.startsWith(".") || name.includes("node_modules"))) return
        trigger()
    })
    return () => watcher.close()
}

/**
 * Loads a test script: its default export, and the browser size it asks for
 * as `export const window = [width, height]`, or undefined. A screenshot costs
 * about eleven of the cart's frames, and a frame drawn in software costs its
 * pixels, so a script that reads few pixels can ask for few.
 */
export async function loadScript(file, root) {
    const mod = await import(pathToFileURL(path.resolve(root, file)).href)
    if (typeof mod.default !== "function") throw new Error(`${file} must export a default async function (cart) { ... }`)
    const asked = mod.window
    if (asked !== undefined && !(Array.isArray(asked) && asked.length === 2 && asked.every((n) => Number.isInteger(n) && n > 0))) {
        throw new Error(`${file}'s window must be [width, height] in CSS pixels, two whole numbers above 0, as --window takes them`)
    }
    return { play: mod.default, window: asked }
}

/** Loads a test script and runs its default export against the game. */
export async function runScript(file, game) {
    const { play } = await loadScript(file, game.root)
    await play(game)
}
