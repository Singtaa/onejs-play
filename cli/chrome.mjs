/**
 * A Chrome this machine already has, driven over the DevTools protocol.
 *
 * Raw CDP over the built-in WebSocket, no npm dependency: the same pattern the
 * site's own harnesses use, and everything a game needs is a handful of
 * methods. Headless by default; `--headed` opens a window a person can watch.
 */
import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { CLOSE_MS, Closing, Hung, alive, bounded, left, listed, memory, removeWithin } from "./closing.mjs"
import { makeTemp, tempRoot } from "./temp.mjs"

const CANDIDATES = {
    darwin: [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    ],
    win32: [
        "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
        "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
        "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    ],
    linux: ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"],
}

/**
 * Chromes that are nobody's own browser, for a headless run on macOS: Chrome
 * for Testing (its own bundle id, com.google.chrome.for.testing), then
 * chrome-headless-shell, each where Playwright and Puppeteer put them, newest
 * first. A headless run of /Applications/Google Chrome.app is that app to
 * macOS: while it runs, it is the person's "Google Chrome", and clicking
 * Chrome in the Dock activates the windowless copy instead of starting theirs
 * (a run left for 16 h kept a person's Chrome from opening at all).
 */
export function headlessCandidates(home = os.homedir(), list = listDir) {
    // macOS paths, whatever the host (the tests ask for them on every OS).
    const join = path.posix.join
    const newest = (dir, prefix) => list(dir)
        .filter((n) => n.startsWith(prefix))
        .sort((a, b) => (Number(b.slice(prefix.length).replace(/\D.*$/, "")) || 0) - (Number(a.slice(prefix.length).replace(/\D.*$/, "")) || 0) || b.localeCompare(a))
        .map((n) => join(dir, n))
    const arches = ["arm64", "x64"]
    const playwright = join(home, "Library", "Caches", "ms-playwright")
    const puppeteer = join(home, ".cache", "puppeteer")
    const testingApp = "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
    return [
        join("/Applications", testingApp),
        ...newest(playwright, "chromium-").flatMap((d) => arches.map((a) => join(d, `chrome-mac-${a}`, testingApp))),
        ...newest(join(puppeteer, "chrome"), "mac").flatMap((d) => arches.map((a) => join(d, `chrome-mac-${a}`, testingApp))),
        ...newest(playwright, "chromium_headless_shell-").flatMap((d) => arches.map((a) => join(d, `chrome-headless-shell-mac-${a}`, "chrome-headless-shell"))),
        ...newest(join(puppeteer, "chrome-headless-shell"), "mac").flatMap((d) => arches.map((a) => join(d, `chrome-headless-shell-mac-${a}`, "chrome-headless-shell"))),
    ]
}

function listDir(dir) {
    try { return fs.readdirSync(dir) } catch { return [] }
}

/** What findChrome says when a headless run on macOS has only the person's own Chrome to use. */
export const OWN_CHROME_WARNING = "a headless run is using your own Google Chrome: while it runs, macOS takes it for your Chrome, and Chrome in the Dock opens to nothing until it ends. Install Chrome for Testing (npx @puppeteer/browsers install chrome@stable, or npx playwright install chromium) or set OJ_CHROME."

/**
 * The browser binary: OJ_CHROME, then, for a headless run on macOS, a Chrome
 * that is not the person's own (headlessCandidates), then the usual places,
 * saying through `warn` when a headless run on macOS falls back to them.
 */
export function findChrome({ headless = true, warn = (m) => console.warn(`ojplay: ${m}`), platform = process.platform, env = process.env, exists = fs.existsSync, home = os.homedir(), list = listDir } = {}) {
    const named = env.OJ_CHROME ?? env.PLAYTEST_CHROME
    if (named) return named
    if (platform === "darwin" && headless) {
        for (const candidate of headlessCandidates(home, list)) if (exists(candidate)) return candidate
        const shell = which("chrome-headless-shell", platform)
        if (shell) return shell
    }
    for (const candidate of CANDIDATES[platform] ?? CANDIDATES.linux) {
        if (path.isAbsolute(candidate)) {
            if (exists(candidate)) {
                if (platform === "darwin" && headless) warn(OWN_CHROME_WARNING)
                return candidate
            }
        } else {
            const found = which(candidate, platform)
            if (found) return found
        }
    }
    throw new Error("No Chrome found. Install Google Chrome, or set OJ_CHROME to a Chromium-based browser binary.")
}

function which(name, platform) {
    const found = spawnSync(platform === "win32" ? "where" : "which", [name], { encoding: "utf8" })
    return found.status === 0 ? found.stdout.trim().split(/\r?\n/)[0] : null
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * How long a browser may take to start and offer a page. Measured on the CI
 * runners (4 cores, Ubuntu and Windows, 2026-09-30): once one Chrome has run
 * on the machine, every start listed its page within 1.5 s, at any number of
 * runs at once. The first start on a fresh machine is another matter: 0.6 to
 * 32.4 s, and 32.4 s is past the 30 s this used to allow, which is how a sweep
 * failed on main with "offered no page". A person's first `ojplay run` after a
 * reboot pays the same. 90 s is 2.8 times that worst cold start.
 */
export const STARTUP_MS = 90000

/** How long a CDP call may go unanswered before it is a hang. */
export const CALL_MS = 30000

/**
 * How long a screenshot may take. A capture waits for the page to draw, and
 * costs about as long as eleven of the cart's own frames at any scale (a
 * clip at a third of a 3x phone took as long as the whole page): 0.2 s at
 * 57 fps and 1.2 s at 12 fps on a Mac's SwiftShader, and 15 to 26 s on
 * windows-latest, whose SwiftShader (Subzero, no GPU) draws a 3x phone at
 * 0.7 fps (6 Nov 2026). CALL_MS refused the font fixture's phone shot there.
 * Every Page.captureScreenshot gets it unless its caller names another time,
 * a playtest's own included: the occlusion fixture's at 30 s failed there on
 * 22 Nov, and the failed.png taken after it answered.
 */
export const CAPTURE_MS = 120000

/** How long a kept profile's browser is given to quit by itself before it is killed (Browser.quit). */
export const QUIT_MS = 10000

/** The time a call gets when its caller names none. */
const timeFor = (method) => method === "Page.captureScreenshot" ? CAPTURE_MS : CALL_MS

/**
 * Launches a browser and attaches to its first page.
 *
 * Chrome picks the debugging port itself (`--remote-debugging-port=0`) and
 * writes it to DevToolsActivePort in the profile, so two runs on one machine
 * cannot collide. The profile is fresh and thrown away: nothing a game does
 * survives into the next run.
 */
/**
 * The command line launch() starts Chrome with.
 *
 * `gpu` leaves the GPU to Chrome. Headless, Chrome otherwise draws on
 * SwiftShader, the software rasteriser, which is right for a check that has to
 * read the same on every machine and wrong for any number about how fast 3D
 * runs: at 960 x 540 it holds 30 fps with 8 animated characters, where this
 * Mac's GPU holds 60 with 192 (docs/multiplayer-seed.md §1.5). Headless Chrome
 * on an Apple silicon Mac gets the real GPU ("ANGLE Metal Renderer") with no
 * flag at all; elsewhere it may fall back to software anyway.
 */
/**
 * The switches launch() owns: the profile, the debugging port and headless
 * mode are how it finds and drives the browser it started, so a caller's own
 * cannot replace them.
 */
const OWNED_SWITCHES = ["--user-data-dir", "--remote-debugging-port", "--remote-debugging-pipe", "--headless"]

/**
 * A caller's own switches, as given, once each is a switch launch() leaves to
 * it. Anything not starting "--" would be read as a page to open.
 */
function callerSwitches(extra) {
    for (const arg of extra) {
        if (typeof arg !== "string" || !arg.startsWith("--")) throw new Error(`Chrome's extra args take switches that start with --, not ${JSON.stringify(arg) ?? String(arg)}`)
        const name = arg.split("=")[0]
        if (OWNED_SWITCHES.includes(name)) throw new Error(`${arg} is launch()'s own: it is how the run finds the browser it started`)
    }
    return extra
}

export function chromeArgs({ headless, window, profile, gpu = false, sound = false, log = null, extra = [] }) {
    return [
        ...(headless ? ["--headless=new"] : []),
        "--remote-debugging-port=0", `--user-data-dir=${profile}`,
        "--no-first-run", "--no-default-browser-check", "--disable-gpu-sandbox",
        // A fake audio output: a cart's AudioContext runs at its own rate and
        // nothing reaches the OS. --mute-audio alone still opened the real
        // output, and on macOS a Chrome killed with a stream open never gives
        // it back: 71 were stuck on one Mac (8 Nov 2026), and coreaudiod
        // ran at 200 to 600% CPU until a reboot. A fake output opens none, so
        // the kill that ends every run (close) leaves nothing behind. Quitting
        // cleanly also gives a stream back, but a headless quit took 4.5 to
        // 12 s on that Mac, on every close. `sound` is a person's own window:
        // it plays, and is asked to quit before anything kills it.
        ...(sound ? [] : ["--disable-audio-output"]),
        // Chrome fetches its cookie key from the OS at the first navigation. On
        // macOS that is the keychain: with none under HOME it is a modal dialog
        // on the person's screen and Page.navigate waits until somebody clicks,
        // and with one it writes Chrome Safe Storage into their login keychain.
        // Linux has the same through the desktop's password store. A throwaway
        // profile needs neither.
        "--use-mock-keychain", "--password-store=basic",
        // A fresh profile sets Chrome to its first-run chores behind the page:
        // it updates its components (downloads, then unzips), installs its
        // default web apps, and fetches models and hints. Idle on about:blank
        // for 40 s, one browser made 108 requests to the outside and logged
        // 241 unzip steps; with these it makes 19 and none (a Mac, 12 Nov
        // 2026). Every run paid that beside a page drawing in software on a
        // 4-core runner, and windows-latest's pages stopped answering for 30 s.
        // A throwaway profile wants none of it, headless or headed.
        "--disable-background-networking", "--disable-component-update", "--disable-default-apps",
        "--disable-extensions", "--disable-sync",
        "--disable-features=OptimizationHints,OptimizationGuideModelDownloading,SegmentationPlatform,MediaRouter,Translate",
        // Software rasteriser unless asked for the GPU: the same pixels and the
        // same speed on every machine. A headed window gets whatever the
        // desktop has.
        ...(headless && !gpu ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] : []),
        // Headless runs talk to ojplay's own server on 127.0.0.1 and nothing
        // else, so they skip the system's proxy settings. This was first taken
        // for the cause of windows-latest's 30 s navigates (6 Nov 2026), after
        // one clean sweep with it; the next sweeps stalled with it in place,
        // and Chrome's network log put the wait in the cookie store's load
        // (launch, offTheRecordPage). It stays because a headless run has no
        // proxy to ask. A headed `ojplay run` keeps the person's proxy, which
        // a cart reaching out from their desktop may need.
        ...(headless ? ["--no-proxy-server"] : []),
        // Chrome's own account of itself, asked for with OJ_CHROME_LOG (chromeLog):
        // its verbose log and its network log, for a stall nothing else can name.
        ...(log ? ["--enable-logging", `--log-file=${log.file}`, "--v=1", `--log-net-log=${log.netlog}`] : []),
        // The caller's own (launch's `args`), after every default and before the page.
        ...callerSwitches(extra),
        `--window-size=${window[0]},${window[1]}`,
        "about:blank",
    ]
}

/**
 * Where Chrome writes its own logs, when OJ_CHROME_LOG names a folder: a
 * verbose log and a network log a browser, named after its profile, kept only
 * for a browser whose page did not answer (Browser.describe) and deleted with
 * any other. CI sets it and uploads what is kept, so a stall on a runner is
 * read from Chrome rather than inferred from what it did not do.
 */
export function chromeLog(profile, folder = process.env.OJ_CHROME_LOG) {
    if (!folder) return null
    fs.mkdirSync(folder, { recursive: true })
    const name = path.basename(profile)
    return { file: path.join(folder, `${name}.log`), netlog: path.join(folder, `${name}.netlog.json`) }
}

/**
 * The port in the text of Chrome's DevToolsActivePort, or null while the file
 * is not yet whole. Chrome creates the file and then writes it, with no rename
 * between, so a read can land on an empty file or on part of the port. The
 * first line alone was trusted once, and an empty file read as port 0: under
 * a sweep's load the start then asked a port nobody listens on for the whole
 * of STARTUP_MS, "offered no page" on whichever cart it hit (onejs-play #9).
 * The file is whole once it holds both its lines, the port and the browser's
 * path, so the port line before the newline is complete.
 */
export function activePort(text) {
    const [first, second] = text.split("\n")
    if (!second || !/^\d+$/.test(first)) return null
    const port = Number(first)
    return port > 0 && port < 65536 ? port : null
}

/**
 * Starts a Chrome of this run's own and returns its Browser. `args` adds
 * Chrome switches after the defaults, for a caller with a need nobody else
 * has: PrimoEden's greybox keeps a covered window drawing at full speed with
 * --disable-backgrounding-occluded-windows (Tachi 448baf80). Switches that
 * launch() needs to find its browser are refused.
 *
 * `profile` names a folder to keep instead of a fresh profile: what a page
 * stores (IndexedDB, and so the cart store) is there for the next launch,
 * and the page opens in the profile's own context even headless, since an
 * off-the-record one keeps its storage in memory. Nothing removes a kept
 * profile, and one Chrome at a time may use it. Storage belongs to the
 * page's origin, so the page needs a fixed port too (start's `port`).
 *
 * `sound` plays the page's sound on the machine's own output, for a window
 * somebody watches and never a headless run. Such a browser is asked to quit
 * before it is killed on every way out, so macOS gets its stream back
 * (chromeArgs).
 */
export async function launch({ headless = true, gpu = false, sound = false, window = [960, 540], say = () => {}, profilePrefix = "oj-chrome-", args: extra = [], profile: kept = null } = {}) {
    // Checked before Chrome starts, so an old Node fails with the fix in hand
    // rather than "WebSocket is not defined" after starting a browser for nothing.
    if (typeof WebSocket !== "function") {
        throw new Error(`oj drives Chrome over Node's built-in WebSocket, which needs Node 22 or newer; this is Node ${process.versions.node}.`)
    }
    // Checked before Chrome starts too, so a refused switch costs no browser.
    callerSwitches(extra)
    if (sound && headless) throw new Error("sound is for a window somebody watches: a headless browser plays none")
    const binary = findChrome({ headless })
    // The prefix names this run's browsers and nothing else. A harness that
    // sweeps orphans with `pkill -f <prefix>` gives its own, so the sweep
    // cannot reach another session's Chrome.
    sweepOrphans(profilePrefix, { say })
    const keep = kept !== null
    const profile = keep ? keptProfile(kept) : makeTemp(profilePrefix)
    const log = chromeLog(profile)
    const args = chromeArgs({ headless, window, profile, gpu, sound, log, extra })
    const began = Date.now()
    const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`
    const child = spawn(binary, args, { stdio: ["ignore", "ignore", "pipe"], detached: process.platform !== "win32" })
    // A kept profile carries no owner mark, so no sweep ever removes it.
    if (!keep) markOwner(profile, child.pid)
    endAtExit(child, keep ? null : profile, { sound })
    watchCaller(child, keep ? "" : profile, sound)
    let stderr = ""
    child.stderr.on("data", (d) => { stderr += d })

    // One deadline for the whole start, generous on purpose (STARTUP_MS): a
    // run that fails here fails for a reason that has nothing to do with the
    // cart.
    const deadline = Date.now() + STARTUP_MS
    const portFile = path.join(profile, "DevToolsActivePort")
    let port = null
    let portText = null
    while (port === null && Date.now() < deadline) {
        if (child.exitCode !== null) break
        try { portText = fs.readFileSync(portFile, "utf8"); port = activePort(portText) } catch {}
        if (port === null) await sleep(100)
    }
    if (port === null) {
        await discard(child, profile, undefined, { keep })
        const file = portText === null ? "no DevToolsActivePort" : `DevToolsActivePort ${JSON.stringify(portText)}, never whole`
        const inUse = keep && child.exitCode !== null ? `; is another Chrome using ${profile}?` : ""
        throw new Error(`Chrome did not start (${binary}; ${file}${inUse}):\n${stderr.slice(-600)}`)
    }
    const portMs = Date.now() - began
    let page = null
    let last = "nothing yet"
    while (page === null && Date.now() < deadline) {
        try {
            const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())
            page = list.find((t) => t.type === "page") ?? null
            last = `targets [${list.map((t) => t.type).join(", ")}]`
        } catch (error) {
            last = `list failed: ${error.message}`
        }
        if (page === null) await sleep(100)
    }
    if (page === null) {
        let portNow = null
        try { portNow = fs.readFileSync(portFile, "utf8") } catch {}
        await discard(child, profile, undefined, { keep })
        throw new Error(`Chrome started but offered no page to attach to within ${STARTUP_MS / 1000}s (port ${port} after ${seconds(portMs)}, read from ${JSON.stringify(portText)}, the file now ${JSON.stringify(portNow)}; last: ${last})`)
    }
    const pageMs = Date.now() - began

    // Headless, the page is opened in a browser context of its own, off the
    // record. A profile's own context keeps its cookies in a store on disk,
    // encrypted with a key the OS hands over, and every request waits for
    // that store to load. On windows-latest's November image the load took
    // 25 to 30 s and more (6 Nov 2026, Chrome's network log:
    // COOKIE_PERSISTENT_STORE_LOAD from 0.28 to 30.42 s, the page's request
    // waiting from 0.29 to 30.42 s), so Page.navigate ran out at 30 s with the
    // local server never asked or asked late. An off-the-record context keeps
    // its cookies in memory, with no store and no key to wait for. A headed
    // `ojplay run` keeps the profile's own context, the one a person expects,
    // and so does a kept profile, whose storage is the reason it is kept.
    let context = null
    if (headless && !keep) {
        try {
            ({ page, context } = await offTheRecordPage(port, deadline))
        } catch (error) {
            await discard(child, profile)
            throw new Error(`Chrome started but opened no page of its own within ${STARTUP_MS / 1000}s: ${error.message}`, { cause: error })
        }
    }

    // The start time, in a form a harness can read back: how close a run
    // under load comes to STARTUP_MS is the number that says whether it holds.
    say(`chrome ${headless ? "headless" : "headed"} ${window[0]}x${window[1]} (${path.basename(binary)}), port after ${seconds(portMs)}, page after ${seconds(pageMs)}${keep ? `, kept profile ${profile}` : ""}`)
    const browser = new Browser(child, profile, page, () => stderr, log, context)
    browser.keepProfile = keep
    browser.sound = sound
    browser.headless = headless
    // From here the browser is ours to close: a step that fails must not
    // leave it running with nobody holding its handle.
    try {
        await browser.open()
        // The page a person types into is the focused, visible tab. Headless
        // Chrome opens it visible but unfocused, and the first key event that
        // reaches it then flips document.visibilityState to "hidden": a hidden
        // page gets no requestAnimationFrame, so the container's frame loop stops
        // dead and everything after that key is lost. Found as Wordie's Enter
        // "never submitting" (#3); Escape, and letters or Enter sent without
        // text, did the same on a blank page. Activating the tab and emulating
        // focus keeps it the page a player would be on.
        await browser.send("Page.bringToFront")
        await browser.send("Emulation.setFocusEmulationEnabled", { enabled: true })
        // --window-size is the window; headless Chrome keeps a toolbar's worth of
        // it for itself, and a 600x600 window came back as a 600x457 viewport. The
        // viewport is what the game measures, so it is set here, exactly.
        if (headless) {
            await browser.send("Emulation.setDeviceMetricsOverride", { width: window[0], height: window[1], deviceScaleFactor: 1, mobile: false })
        }
        const ready = await browser.waitForRenderer(deadline)
        say(`renderer after ${seconds(ready - began)}`)
        // Software drawing takes every core it is given, so it is given only
        // what nothing else wants: on windows-latest it fired timers 12.4 s
        // late while ubuntu-latest, as loaded, fired them on time.
        if (headless && !gpu) {
            const known = await browser.processes()
            say(known.failed ? `drawing at its own priority (${known.failed})` : lowerDrawing(known.list))
        }
    } catch (e) {
        await browser.close()
        throw e
    }
    return browser
}

/**
 * The folder a kept profile lives in, made if it is new. A DevToolsActivePort
 * left by its last browser names a port nobody listens on now, and a start
 * that read it would ask that port until STARTUP_MS, so it goes first.
 */
function keptProfile(folder) {
    const profile = path.resolve(folder)
    fs.mkdirSync(profile, { recursive: true })
    fs.rmSync(path.join(profile, "DevToolsActivePort"), { force: true })
    return profile
}

/**
 * A page in a new browser context, off the record: Target.createBrowserContext
 * then Target.createTarget, asked over the browser's own socket, which closes
 * once the page exists (the context lives as long as the browser does).
 * Resolves to the page as /json/list would list it, and the context's id.
 */
async function offTheRecordPage(port, deadline) {
    const { webSocketDebuggerUrl } = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json())
    const ws = new WebSocket(webSocketDebuggerUrl)
    await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new Error("the browser's CDP socket failed")) })
    let id = 0
    const pending = new Map()
    ws.onmessage = (e) => {
        const m = JSON.parse(e.data)
        pending.get(m.id)?.(m)
        pending.delete(m.id)
    }
    const ask = (method, params) => new Promise((ok, no) => {
        const n = ++id
        const timer = setTimeout(() => { pending.delete(n); no(new Error(`${method} did not answer`)) }, Math.max(1000, deadline - Date.now()))
        pending.set(n, (m) => {
            clearTimeout(timer)
            if (m.error) no(new Error(`${method}: ${m.error.message}`))
            else ok(m.result)
        })
        ws.send(JSON.stringify({ id: n, method, params }))
    })
    try {
        const { browserContextId } = await ask("Target.createBrowserContext", { disposeOnDetach: false })
        const { targetId } = await ask("Target.createTarget", { url: "about:blank", browserContextId })
        return { context: browserContextId, page: { id: targetId, type: "page", webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/${targetId}` } }
    } finally {
        ws.close()
    }
}

/** The Browser-domain calls that name a context: sent from a page, they mean the page's. */
const CONTEXT_CALLS = new Set(["Browser.grantPermissions", "Browser.resetPermissions", "Browser.setPermission", "Browser.setDownloadBehavior"])

/**
 * Stops Chrome and deletes its profile, unless `keep`: every way out of a
 * run, failed or not. Each is a step of `closing`, so a run says which was slow, and neither
 * may hold the run past CLOSE_MS: one that does not finish is said as hung,
 * with what is still running, and the run exits with its verdict.
 *
 * `known` is Chrome's own list of its processes, asked before the kill
 * (Browser.processes), or why it could not be had. With it, each listed
 * process is ended from here, one call to the OS each, and each is watched
 * until it has gone: on 22 Nov a stalled run held windows-latest so hard that
 * taskkill, which has to be started as a process, did not return in 20 s,
 * and the run's processes could not be listed after it either (onejs-play CI
 * 45004068212). Without the list, the browser's tree is walked as before:
 * taskkill /T /F on Windows, the process group elsewhere.
 *
 * In tests, `end` stands in for ending one process, `killWith` for taskkill,
 * `lister` for the process list `left` reads, and `timeoutMs` for CLOSE_MS.
 */
export async function discard(child, profile, closing = new Closing(), { known = null, end = endProcess, killWith = null, lister = undefined, timeoutMs = CLOSE_MS, keep = false } = {}) {
    atExit.delete(child)
    unwatch(child)
    await closing.stepAsync("chrome", () => kill(child, profile, { known, end, killWith, lister, timeoutMs }))
    if (!keep) await closing.stepAsync("profile", () => removeWithin(profile, timeoutMs))
}

/**
 * A browser outlives the Node that started it unless something closes it: it
 * leads its own process group on Mac and Linux (detached), so nothing the OS
 * does to its parent reaches it. The commands close it on a finish and on
 * SIGINT and SIGTERM. A Node that exits any other way (a crash, a
 * process.exit, a library caller that never closes) ends what it still holds
 * here, at its exit; one killed outright (SIGKILL, a harness's timeout) can
 * run nothing, and its browser's watcher (watchCaller) ends what it left. On
 * 2 Dec 2026 a browser left that way ran 16 hours on a Mac, and because it
 * was started from /Applications/Google Chrome.app, macOS took it for the
 * person's own Chrome: their Dock click went to a browser with no window, and
 * their Chrome would not open until it was ended.
 */
const atExit = new Map()
let exitHooked = false

/**
 * Ends `child`'s browser and removes its profile (none for a kept one) when
 * this process exits, unless it is discarded first. One that plays `sound` is
 * left to its watcher, which asks it to quit before it kills it.
 */
export function endAtExit(child, profile, { sound = false } = {}) {
    if (!child?.pid || (sound && process.platform !== "win32")) return
    atExit.set(child, profile)
    if (exitHooked) return
    exitHooked = true
    // An exit handler runs only synchronous code, and ending a process group is.
    process.on("exit", () => {
        for (const [c, p] of atExit) {
            unwatch(c)
            endGroup(c.pid)
            if (p !== null) try { fs.rmSync(p, { recursive: true, force: true }) } catch { /* swept by the next launch */ }
        }
        atExit.clear()
    })
}

/**
 * What ends a browser when the process that launched it is gone, however it
 * went: a SIGKILL, or a TERM it did not handle, runs no exit handler, and
 * the browser's own process group is out of reach of anything sent to the
 * caller's. On 9 Dec 2026 mac-slot stopped a pe-playtest sweep with TERM and
 * then KILL, and its Chrome ran on for 28 minutes at 1.4 cores (Tachi
 * 335379b0). So every launch starts a watcher of its own, a shell loop in a
 * process group of its own too: while the caller lives it checks twice a
 * second, it leaves quietly when the browser ends first, and when the caller
 * has gone it kills the browser's group, waits up to 5 s for the browser to
 * go, and removes the profile (a kept one is passed as ""). A browser that
 * plays sound is sent TERM first and given 10 s to quit, since macOS keeps a
 * killed one's stream open. A close stops the watcher first (unwatch). Mac and
 * Linux. Windows needs none: there the browser is not detached and ends
 * with its caller, a hard kill included (measured 11 Dec 2026 on a PC: a
 * headless test's Chrome gone in under 0.2 s after taskkill /F, a windowed
 * kept-profile Open's within 8 s of Stop-Process -Force, 3 rounds each; a
 * Node watcher tried there slowed Windows CI's Chrome starts tenfold).
 */
export const WATCH_SCRIPT = [
    `caller=$1; browser=$2; profile=$3; sound=$4`,
    `while kill -0 "$caller" 2>/dev/null; do kill -0 "$browser" 2>/dev/null || exit 0; sleep 0.5; done`,
    `if [ -n "$sound" ]; then kill -TERM "$browser" 2>/dev/null; i=0; while kill -0 "$browser" 2>/dev/null && [ $i -lt 100 ]; do sleep 0.1; i=$((i+1)); done; fi`,
    `kill -KILL -"$browser" 2>/dev/null`,
    `i=0; while kill -0 "$browser" 2>/dev/null && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done`,
    `[ -z "$profile" ] || rm -rf "$profile"`,
].join("\n")
const watchers = new Map()

function watchCaller(child, profile, sound = false) {
    if (process.platform === "win32" || !child?.pid) return
    try {
        const watcher = spawn("/bin/sh", ["-c", WATCH_SCRIPT, "oj-chrome-watch", String(process.pid), String(child.pid), profile, sound ? "1" : ""], { detached: true, stdio: "ignore" })
        watcher.on("error", () => { watchers.delete(child) })
        watcher.unref()
        watchers.set(child, watcher)
    } catch { /* no watcher: the exit handler and sweepOrphans remain, as before */ }
}

/** Stops `child`'s watcher, for a browser this process is ending itself. */
function unwatch(child) {
    const watcher = watchers.get(child)
    watchers.delete(child)
    try { watcher?.kill("SIGKILL") } catch { /* already gone */ }
}

/** Ends a browser and everything in its process group; on Windows, the browser itself. */
function endGroup(pid) {
    try { process.kill(process.platform === "win32" ? pid : -pid, "SIGKILL") } catch { /* already gone */ }
}

/** The file in a profile that names who started its browser. Chrome ignores files it does not know in a profile. */
export const OWNER_FILE = "oj-owner.json"

/** Writes which process started the browser of `profile`, and the browser's own pid, for sweepOrphans. */
export function markOwner(profile, browser, owner = process.pid) {
    try { fs.writeFileSync(path.join(profile, OWNER_FILE), JSON.stringify({ owner, browser })) } catch { /* no sweep for this one, as before */ }
}

/** The command line of a running process, or null (Mac and Linux; null on Windows). */
function commandOf(pid) {
    if (process.platform === "win32") return null
    const r = bounded("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" }, 2000)
    return r.status === 0 ? r.stdout.trim() : null
}

/**
 * Ends the browsers whose starter has gone and removes their profiles: the
 * temp folders named `prefix` whose OWNER_FILE names a process that is no
 * longer alive. A folder with no owner file, or whose owner lives, is another
 * run's, possibly another session's, and is left alone. A browser is ended
 * only when its pid is alive and its command line names its own profile, so
 * a pid the OS has given to something else is never touched; on Windows the
 * command line is not read, and only the folder is removed (it stays while a
 * browser holds it). Returns the folders removed.
 */
export function sweepOrphans(prefix, { root = tempRoot(), say = () => {}, command = commandOf } = {}) {
    const swept = []
    let names = []
    try { names = fs.readdirSync(root).filter((n) => n.startsWith(prefix)) } catch { return swept }
    for (const name of names) {
        const profile = path.join(root, name)
        let mark
        try { mark = JSON.parse(fs.readFileSync(path.join(profile, OWNER_FILE), "utf8")) } catch { continue }
        if (!Number.isInteger(mark?.owner) || alive(mark.owner)) continue
        if (Number.isInteger(mark.browser) && alive(mark.browser) && command(mark.browser)?.includes(profile)) endGroup(mark.browser)
        // A browser just ended may still be letting go of its files.
        try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }) } catch { continue }
        if (!fs.existsSync(profile)) swept.push(profile)
    }
    if (swept.length > 0) say(`swept ${swept.length} browser profile(s) left by runs that ended without closing them`)
    return swept
}

/** Ends one process, ignoring one that has already gone. */
function endProcess(pid) {
    try { process.kill(pid, "SIGKILL") } catch (error) { if (error.code !== "ESRCH") throw error }
}

async function kill(child, profile, { known, end, killWith, lister, timeoutMs }) {
    if (!child?.pid) return
    const list = known?.list ?? null
    const tree = [{ id: child.pid, type: "browser" }, ...(list ?? []).filter((p) => p.id !== child.pid)]
    const said = []
    if (list === null || killWith !== null) {
        if (killWith === null && process.platform !== "win32") {
            try { process.kill(-child.pid, "SIGKILL") } catch { /* already gone */ }
        } else {
            // Walked before the browser is ended: the walk starts from it.
            const [command, args] = killWith ?? ["taskkill", ["/pid", String(child.pid), "/T", "/F"]]
            if (bounded(command, args, { stdio: "ignore" }, timeoutMs).timedOut) said.push(`${path.basename(command)} of ${child.pid} did not return in ${timeoutMs / 1000} s`)
        }
    }
    for (const p of tree) {
        try { end(p.id) } catch (error) { p.refused = error.code ?? error.message }
    }
    // Watched from the kill itself, so a walk that ran out of time does not count against what it ended.
    const ended = Date.now()
    let outlived = tree.filter((p) => alive(p.id))
    while (outlived.length > 0 && Date.now() - ended < timeoutMs) {
        await sleep(100)
        outlived = outlived.filter((p) => alive(p.id))
    }
    if (outlived.length === 0 && said.length === 0) return
    const named = (ps) => ps.map((p) => `${p.id} ${p.type}${p.refused ? ` (its kill: ${p.refused})` : ""}`).join(", ")
    if (outlived.length > 0) said.push(`${outlived.length} of ${list === null ? "the" : "Chrome's"} ${tree.length} processes outlived the kill by ${timeoutMs / 1000} s: ${named(outlived)}`)
    said.push(list === null ? `before it, Chrome's own list could not be asked (${known?.failed ?? "no browser to ask"})` : `before it, Chrome listed ${named(tree)}`)
    throw new Hung(`${said.join("; ")}; by its profile, left: ${left(profile, { lister })}; ${memory()}`)
}

/** A CDP session on one page, with the console kept. */
export class Browser {
    constructor(child, profile, page, stderr = () => "", log = null, context = null) {
        /** The browser context the page is in, or null for the profile's own (launch, offTheRecordPage). */
        this.context = context
        /** What Chrome has written to stderr so far. */
        this.stderr = stderr
        /** Chrome's own log files (chromeLog), or null; kept once describe() has been asked. */
        this.log = log
        this.keepLog = false
        this.child = child
        this.profile = profile
        /** A profile launch() was given to keep: the close leaves it. */
        this.keepProfile = false
        this.sound = false
        // Nobody can answer a dialog in one: receive() does.
        this.headless = false
        this.page = page
        /** When this browser was attached to: what a run's CPU is divided by (cpuCost). */
        this.began = Date.now()
        /** What Chrome's processes used over its life, said at close (cpuCost), or null when it could not be asked. */
        this.cost = null
        this.id = 0
        this.pending = new Map()
        /** Every console line, as `{ level, text }`, in order. */
        this.console = []
        /** Listeners for console lines as they arrive. */
        this.listeners = new Set()
    }

    async open() {
        this.ws = new WebSocket(this.page.webSocketDebuggerUrl)
        this.ws.onmessage = (e) => this.receive(JSON.parse(e.data))
        await new Promise((ok, no) => { this.ws.onopen = ok; this.ws.onerror = () => no(new Error("CDP socket failed")) })
        await this.send("Runtime.enable")
        await this.send("Page.enable")
        await this.send("Log.enable")
    }

    receive(m) {
        if (m.id && this.pending.has(m.id)) { this.pending.get(m.id)(m); this.pending.delete(m.id); return }
        let line = null
        if (m.method === "Runtime.consoleAPICalled") {
            const text = m.params.args.map((a) => a.value ?? a.description ?? "").join(" ")
            line = { level: m.params.type === "warning" ? "warn" : m.params.type, text }
        } else if (m.method === "Runtime.exceptionThrown") {
            const d = m.params.exceptionDetails
            line = { level: "error", text: d.exception?.description ?? d.text }
        } else if (m.method === "Log.entryAdded") {
            // Network failures and the like: a 404 on an asset is an error
            // here and nowhere else.
            const e = m.params.entry
            line = { level: e.level === "warning" ? "warn" : e.level, text: `${e.source}: ${e.text}${e.url ? " " + e.url : ""}` }
        } else if (m.method === "Page.javascriptDialogOpening" && this.headless) {
            // An open dialog stops the page, and every call after it goes unanswered. Unity opens one for
            // an error it can't get past: a sound file that isn't sound left two runs saying only "did not
            // answer in 30s". An error, since the site's frame lets no cart open one.
            this.call("Page.handleJavaScriptDialog", { accept: true }, m.sessionId).catch(() => {})
            if (m.params.type !== "beforeunload") line = { level: "error", text: `the page opened a dialog, closed here (${m.params.type}): ${m.params.message}` }
        }
        if (line !== null) {
            // Unity ends every log with a newline of its own.
            line.text = line.text.replace(/\s+$/, "")
            this.console.push(line)
            for (const listener of this.listeners) listener(line)
        }
    }

    /**
     * A CDP call that gives up rather than hanging: an unanswered call would
     * leave node exiting on an empty event loop with nothing cleaned up, and
     * a browser left running keeps playing whatever it was in.
     *
     * Resolves to the raw protocol message, error and all, so a caller that
     * attaches to other targets (a game in a cross-origin frame is its own
     * target) can pass a sessionId and read what came back. `send` is the
     * unwrapped form for the common case.
     */
    call(method, params = {}, sessionId, timeoutMs = timeFor(method)) {
        // A permission granted from the page is for the page: in its own
        // context, unless the caller named another. A playtest script written
        // before the page had a context of its own keeps working unchanged.
        if (this.context !== null && CONTEXT_CALLS.has(method) && params.browserContextId === undefined) {
            params = { ...params, browserContextId: this.context }
        }
        return new Promise((ok, no) => {
            const id = ++this.id
            const timer = setTimeout(() => { this.pending.delete(id); no(new Error(`CDP ${method} did not answer in ${timeoutMs / 1000}s`)) }, timeoutMs)
            this.pending.set(id, (m) => { clearTimeout(timer); ok(m) })
            this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }))
        })
    }

    async send(method, params = {}, sessionId, timeoutMs = timeFor(method)) {
        const m = await this.call(method, params, sessionId, timeoutMs)
        if (m.error) throw new Error(`${method}: ${m.error.message}`)
        return m.result
    }

    /** Evaluates in the page. Resolves to the value, or throws the exception's text. */
    async eval(expression) {
        const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
        return r.result?.value
    }

    navigate(url) {
        return this.send("Page.navigate", { url })
    }

    /**
     * Waits until the page's renderer answers, by `deadline` (a Date.now()),
     * and resolves to when it did.
     *
     * A listed page is not a live one: a page can be listed before its
     * renderer answers, and a navigate sent to it then waits on that
     * renderer. So the start is not over until the renderer answers, inside
     * the start's own deadline. This was first written for windows-latest's
     * 30 s navigates (6 Nov 2026), taking the cause for the GPU process; the
     * cause turned out to be the cookie store's load (launch), and this wait
     * stays because it costs one call on a page that answers.
     */
    async waitForRenderer(deadline, askMs = 5000) {
        for (;;) {
            const left = deadline - Date.now()
            if (left <= 0) throw new Error(`Chrome's page did not answer within ${STARTUP_MS / 1000}s of starting: its renderer is stuck, so nothing could load in it`)
            const m = await this.call("Runtime.evaluate", { expression: "1", returnByValue: true }, undefined, Math.min(askMs, left)).catch(() => null)
            if (m !== null && m.result?.result?.value === 1) return Date.now()
            if (m !== null) await sleep(100)
        }
    }

    /**
     * What the page says about itself after a navigate that did not answer,
     * each question given a few seconds: where it is and how far it loaded,
     * and whether its renderer answers at all. One line, for the error.
     */
    async describe() {
        const ask = (what, method, params) => this.send(method, params, undefined, 5000).then((r) => r, (e) => ({ failed: `${what} did not answer either (${e.message.replace(/^CDP /, "")})` }))
        const page = await ask("the page", "Runtime.evaluate", { expression: "location.href + ' ' + document.readyState", returnByValue: true })
        const history = await ask("its history", "Page.getNavigationHistory", {})
        // Where a late request spent its time: before connecting is the
        // proxy decision and the lookup, after it the server.
        const timing = page.failed ? null : await ask("its timing", "Runtime.evaluate", {
            expression: "(() => { const n = performance.getEntriesByType('navigation')[0]; if (!n) return ''; const s = (t) => (t / 1000).toFixed(1); return `fetch ${s(n.fetchStart)} s, connect ${s(n.connectStart)} s, request ${s(n.requestStart)} s, response ${s(n.responseStart)} s` })()",
            returnByValue: true,
        })
        const said = []
        said.push(page.failed ?? `the page is at ${page.result?.value}`)
        if (timing?.result?.value) said.push(`its navigation timing: ${timing.result.value}`)
        if (history.failed) said.push(history.failed)
        else said.push(`history ${history.entries.map((e) => e.url).join(" > ")}`)
        const tail = this.stderr().trim().split("\n").slice(-3).join(" | ")
        if (tail !== "") said.push(`chrome's stderr ends: ${tail.slice(-400)}`)
        const kept = this.keep()
        if (kept) said.push(`chrome's own log is kept at ${kept}`)
        return said.join("; ")
    }

    /**
     * Which of Chrome's processes are working, for a page that stopped
     * answering: the CPU each kind used over `ms`, asked of the browser
     * rather than the page, since the page is the one that is stuck. A GPU
     * process at a full core is drawing too slowly to answer; one at nothing
     * is waiting on something that never comes. Always one line: when the
     * browser cannot be asked either, which step failed and how, each given
     * `waitMs`, since a browser that stopped answering too is itself the
     * answer. Twice on windows-latest (13 and 22 Nov) it said nothing instead.
     */
    async busy(ms = 2000, waitMs = 5000) {
        const browser = await this.browserSocket(waitMs)
        if (browser.failed) return `chrome's processes could not be asked: ${browser.failed}`
        try {
            let before, after
            try { before = await browser.processes() } catch (e) { return `chrome's processes could not be asked: the browser's first SystemInfo.getProcessInfo ${e.message}` }
            const began = Date.now()
            await sleep(ms)
            try { after = await browser.processes() } catch (e) { return `chrome's processes could not be asked: the browser answered once, then its second SystemInfo.getProcessInfo ${e.message}` }
            const used = cpuUsed(before, after, (Date.now() - began) / 1000)
            return `chrome's processes ${used}; the machine has ${os.cpus().length} cores, ${memory()} and ${chromesOnMachine()}`
        } catch (e) {
            return `chrome's processes could not be asked: asking the browser threw (${e.message})`
        } finally {
            browser.ws.close()
        }
    }

    /**
     * Chrome's processes as it lists them itself, `[{ id, type }]`, or
     * `{ failed }` saying why it could not be asked within `waitMs` each step.
     * Asked of the browser, not the page, so a stalled page does not stop it.
     */
    async processes(waitMs = 5000) {
        const browser = await this.browserSocket(waitMs)
        if (browser.failed) return { failed: browser.failed }
        try {
            return { list: (await browser.processes()).map((p) => ({ id: p.id, type: p.type, cpuTime: p.cpuTime })) }
        } catch (e) {
            return { failed: `the browser's SystemInfo.getProcessInfo ${e.message}` }
        } finally {
            browser.ws.close()
        }
    }

    /** A socket on the browser itself, with `processes()` to ask it SystemInfo.getProcessInfo; or `{ failed }` saying which step did not answer in `waitMs`. */
    async browserSocket(waitMs) {
        const wait = `${waitMs / 1000} s`
        if (!this.page?.webSocketDebuggerUrl) return { failed: "there is no page to find the browser by" }
        const { port } = new URL(this.page.webSocketDebuggerUrl)
        const version = `http://127.0.0.1:${port}/json/version`
        let socketUrl
        try {
            const r = await fetch(version, { signal: AbortSignal.timeout(waitMs) })
            const text = await r.text()
            try { socketUrl = JSON.parse(text).webSocketDebuggerUrl } catch { /* said below */ }
            if (typeof socketUrl !== "string") return { failed: `the browser's ${version} answered with no socket (HTTP ${r.status}: ${text.slice(0, 80)})` }
        } catch (e) {
            return { failed: e.name === "TimeoutError" ? `the browser's ${version} did not answer in ${wait}` : `the browser's ${version} failed (${e.cause?.code ?? e.message})` }
        }
        const ws = new WebSocket(socketUrl)
        const opened = await new Promise((ok) => {
            const timer = setTimeout(() => ok(`did not open in ${wait}`), waitMs)
            ws.onopen = () => { clearTimeout(timer); ok(null) }
            ws.onerror = (e) => { clearTimeout(timer); ok(`did not open (${e.message || e.error?.message || "a socket error"})`) }
        })
        if (opened !== null) {
            ws.close()
            return { failed: `the browser's socket ${socketUrl} ${opened}` }
        }
        let id = 0
        const processes = () => new Promise((ok, no) => {
            const mine = ++id
            const timer = setTimeout(() => no(new Error(`did not answer in ${wait}`)), waitMs)
            ws.onmessage = (e) => {
                const m = JSON.parse(e.data)
                if (m.id !== mine) return
                clearTimeout(timer)
                if (m.error) no(new Error(`failed (${m.error.message})`))
                else ok(m.result.processInfo)
            }
            ws.send(JSON.stringify({ id: mine, method: "SystemInfo.getProcessInfo" }))
        })
        return { ws, processes }
    }

    /** Keeps Chrome's own log past close, for a run that failed: where it is, or null with none asked for. */
    keep() {
        if (!this.log) return null
        this.keepLog = true
        return `${this.log.file} and ${this.log.netlog}`
    }

    async screenshot(file) {
        const s = await this.send("Page.captureScreenshot", { format: "png" })
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, Buffer.from(s.data, "base64"))
        return file
    }

    async mouse(type, x, y, button = "left") {
        await this.send("Input.dispatchMouseEvent", {
            type, x, y, button: type === "mouseMoved" ? "none" : button,
            buttons: type === "mousePressed" || type === "mouseMoved" && this.down ? 1 : 0, clickCount: 1,
        })
    }

    async key(type, code) {
        await this.send("Input.dispatchKeyEvent", keyEvent(type, code))
    }

    /**
     * Counts the page's frames from its start, for the cost line said at
     * close: in software drawing the GPU process's CPU follows the frames
     * drawn (on 22 Nov on this Mac's SwiftShader, about 10 cores at 40 frames
     * a second and 1 at 5.5). Asked before the page is navigated.
     */
    async countFrames() {
        await this.send("Page.addScriptToEvaluateOnNewDocument", { source: "globalThis.__ojFrames = { n: 0, since: performance.now() }; (function frame() { __ojFrames.n++; requestAnimationFrame(frame) })()" })
    }

    /** How fast the page has drawn since it started, as a phrase, or why it is not known; asked for 3 s at most, so a stalled page does not hold the close. */
    async frames() {
        try {
            const r = await this.send("Runtime.evaluate", { expression: "globalThis.__ojFrames ? __ojFrames.n / ((performance.now() - __ojFrames.since) / 1000) : null", returnByValue: true }, undefined, 3000)
            const rate = r.result?.value
            return typeof rate === "number" ? `${rate.toFixed(1)} frames a second` : "uncounted frames (the page has no counter)"
        } catch (e) {
            return `uncounted frames (${e.message})`
        }
    }

    /**
     * Asks Chrome to quit and waits up to `waitMs` for it to go, for a kept
     * profile: a kill can beat what the page stored to the disk, and the next
     * launch then reads none of it (localStorage was seen lost that way). For
     * one that plays sound too, whose stream macOS keeps if it is killed. What
     * happened, as a phrase; the kill that follows ends whatever is left.
     */
    async quit(waitMs = QUIT_MS) {
        const socket = await this.browserSocket(Math.min(waitMs, 5000))
        if (socket.failed) return `not asked to quit: ${socket.failed}`
        const gone = new Promise((ok) => this.child.exitCode !== null ? ok(true) : this.child.once("exit", () => ok(true)))
        socket.ws.send(JSON.stringify({ id: 1, method: "Browser.close" }))
        const quit = await Promise.race([gone, sleep(waitMs).then(() => false)])
        try { socket.ws.close() } catch { /* going anyway */ }
        return quit ? "quit" : `still running ${waitMs / 1000} s after it was asked to quit`
    }

    /** Closes Chrome, its steps recorded in `closing` (closing.mjs). */
    async close(closing = new Closing()) {
        const frames = this.ws ? await this.frames() : null
        if (this.keepProfile || this.sound) await closing.stepAsync("quit", () => this.quit())
        try { this.ws?.close() } catch { /* going anyway */ }
        // Chrome's own list, while it can still answer: what the kill ends and watches.
        let known = null
        // A list that could not be had says why, beside its length: the close then walks the tree instead.
        await closing.stepAsync("list", async () => {
            known = await this.processes()
            return known.failed ?? `${known.list.length} processes`
        })
        if (known.list) this.cost = cpuCost(known.list, (Date.now() - this.began) / 1000, frames)
        await discard(this.child, this.profile, closing, { known, keep: this.keepProfile })
        if (this.log && !this.keepLog) {
            for (const file of [this.log.file, this.log.netlog]) {
                try { fs.rmSync(file, { force: true, maxRetries: 3, retryDelay: 100 }) } catch { /* a locked log is not worth failing over */ }
            }
        }
    }
}

const NAMED = {
    Space: [" ", 32, " "], Enter: ["Enter", 13, "\r"], NumpadEnter: ["Enter", 13, "\r"], Escape: ["Escape", 27], Backspace: ["Backspace", 8], Tab: ["Tab", 9],
    ArrowLeft: ["ArrowLeft", 37], ArrowUp: ["ArrowUp", 38], ArrowRight: ["ArrowRight", 39], ArrowDown: ["ArrowDown", 40],
    ShiftLeft: ["Shift", 16], ShiftRight: ["Shift", 16], ControlLeft: ["Control", 17], AltLeft: ["Alt", 18],
    Delete: ["Delete", 46], Home: ["Home", 36], End: ["End", 35], PageUp: ["PageUp", 33], PageDown: ["PageDown", 34],
}

/**
 * A DOM `code` (KeyA, Digit1, Space, ArrowLeft) as the key and virtual key
 * code Chrome wants beside it, plus the text the key types when it types
 * any: Enter types a carriage return, the way a real keyboard's does.
 */
/**
 * Puts each GPU process in `list` (Chrome's own, Browser.processes) below
 * normal priority, and says so, or says what it could not lower. Headless
 * without --gpu that process is SwiftShader, which draws as fast as the cores
 * let it: 1.2 to 3.7 of windows-latest's 4 in every run of the 22 Nov sweep
 * (CI 45008885747). Chrome raises its GPU threads above normal on Windows,
 * so there the drawing outran Node, the page's own renderer and taskkill,
 * and the sweep's timers fired up to 12.4 s late, where ubuntu-latest's,
 * under the same load, fired on time. Below normal, it draws with what is
 * left once they have had theirs; nothing a playtest reads is slower for it
 * but the frame rate, which a playtest does not check.
 */
export function lowerDrawing(list, setPriority = os.setPriority) {
    const gpu = list.filter((p) => p.type === "GPU")
    if (gpu.length === 0) return "drawing at its own priority (no GPU process listed)"
    const refused = []
    for (const p of gpu) {
        try { setPriority(p.id, os.constants.priority.PRIORITY_BELOW_NORMAL) } catch (e) { refused.push(`${p.id} GPU: ${e.code ?? e.message}`) }
    }
    return refused.length === 0 ? "drawing below normal priority" : `drawing at its own priority (${refused.join(", ")})`
}

/**
 * What each kind of Chrome process has used since it started, in CPU seconds
 * and in cores over the browser's `seconds`, busiest first, as one line: a
 * process that has ended is not in Chrome's list and is not counted.
 * `frames` says how fast the page drew (Browser.frames), beside it.
 */
export function cpuCost(list, seconds, frames = null) {
    const used = new Map()
    for (const p of list) used.set(p.type, (used.get(p.type) ?? 0) + p.cpuTime)
    const kinds = [...used].sort((a, b) => b[1] - a[1])
    return `chrome's CPU over its ${seconds.toFixed(1)} s${frames ? ` at ${frames}` : ""}: ${kinds.map(([type, s]) => `${type} ${s.toFixed(1)} s (${(s / seconds).toFixed(2)} cores)`).join(", ")}`
}

/**
 * The CPU each kind of Chrome process used between two SystemInfo.getProcessInfo
 * samples `seconds` apart, busiest first, as one line. A process only in the
 * second sample started in between and counts from nothing.
 */
export function cpuUsed(before, after, seconds) {
    const was = new Map(before.map((p) => [p.id, p.cpuTime]))
    const used = new Map(), total = new Map()
    for (const p of after) {
        used.set(p.type, (used.get(p.type) ?? 0) + Math.max(0, p.cpuTime - (was.get(p.id) ?? 0)))
        total.set(p.type, (total.get(p.type) ?? 0) + p.cpuTime)
    }
    const kinds = [...used].sort((a, b) => b[1] - a[1])
    // The total beside each says whether the figure is believable: more
    // seconds than the cores could give is Chrome's counter, not the work.
    return `(${after.length} of them) over ${seconds.toFixed(1)} s, CPU used: ${kinds.map(([type, s]) => `${type} ${s.toFixed(2)} s (${total.get(type).toFixed(1)} s since it started)`).join(", ")}`
}

/**
 * How many Chrome processes the whole machine is running, as a phrase, or
 * why they went uncounted. Beside a stalled browser's own count it says
 * whether the browser had the machine to itself: an earlier run's Chrome that
 * outlived its kill draws on the same cores. A count that ran out of time is
 * said as uncounted: on 22 Nov one said 0 beside Chrome's own 13.
 * `lister` and `timeoutMs` stand in for the platform's own in tests.
 */
export function chromesOnMachine({ lister = process.platform === "win32" ? ["tasklist", ["/fi", "imagename eq chrome.exe", "/fo", "csv", "/nh"]] : ["ps", ["-axo", "comm="]], timeoutMs = 10_000 } = {}) {
    const rows = listed(lister, timeoutMs)
    if (rows.failed) return `uncounted Chrome processes (${rows.failed})`
    const count = process.platform === "win32"
        ? rows.out.split("\n").filter((line) => line.toLowerCase().startsWith('"chrome.exe"')).length
        : rows.out.split("\n").filter((line) => /chrom(e|ium)/i.test(path.basename(line.trim()))).length
    return `${count} Chrome processes in all`
}

export function keyOf(code) {
    if (NAMED[code]) return NAMED[code][2] === undefined
        ? { key: NAMED[code][0], vk: NAMED[code][1] }
        : { key: NAMED[code][0], vk: NAMED[code][1], text: NAMED[code][2] }
    let m = /^Key([A-Z])$/.exec(code)
    if (m) return { key: m[1].toLowerCase(), vk: m[1].charCodeAt(0), text: m[1].toLowerCase() }
    m = /^Digit(\d)$/.exec(code)
    if (m) return { key: m[1], vk: m[1].charCodeAt(0), text: m[1] }
    m = /^F(\d{1,2})$/.exec(code)
    if (m) return { key: code, vk: 111 + Number(m[1]) }
    throw new Error(`Unknown key code ${code}. Use DOM codes: KeyA, Digit1, Space, ArrowLeft, Enter.`)
}

/**
 * The CDP event for one key edge, shaped the way Chrome describes a real
 * keystroke: a key that types something goes down as `keyDown` carrying its
 * text, one that types nothing as `rawKeyDown` (Puppeteer's rule too).
 */
export function keyEvent(type, code) {
    const k = keyOf(code)
    const base = { key: k.key, code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk }
    if (type !== "keyDown") return { type, ...base }
    return k.text === undefined
        ? { type: "rawKeyDown", ...base }
        : { type: "keyDown", ...base, text: k.text, unmodifiedText: k.text }
}
