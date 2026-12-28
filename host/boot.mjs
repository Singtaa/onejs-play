/**
 * The script that boots the container and loads a game into it.
 *
 * Two documents run a game: the sandbox document on a game's own origin, and
 * the page `ojplay run` serves on a developer's machine. They differ in where the
 * container's files are, how the bundle arrives, and whom they tell when the
 * game is up; they must not differ in how the container is booted and handed
 * the game, because that is the contract with the container app
 * (`__ojPlay.load`), and a copy of it that drifts fails only at runtime.
 *
 * So the boot is written once here, as source text a document inlines, with
 * the three differences as parameters. Each is a piece of JavaScript rather
 * than a value, because what varies is behaviour: `bundle` fetches a stored
 * file on one origin and asks a parent frame on another.
 */

/**
 * @param {object} options
 * @param {string} options.runtime  URL prefix of the container's files, no trailing slash
 * @param {object} options.manifest What `__ojPlay.load` is handed beside the source
 * @param {string} options.bundle   JS declaring `function bundle()` that resolves to the game's source
 * @param {string} options.report   JS declaring `function report(type, payload)`; type is "ready" (payload has ms) or "error" (payload has message)
 * @param {string} [options.light]  JS declaring `const lightHost`, what the container is handed to hear each named bake (ojplay/container's LightHost); none by default
 * @returns {string} the script body; the document supplies `canvas` (id c) and `status` (id s)
 */
export function containerBoot({ runtime, manifest, bundle, report, light = "const lightHost = null" }) {
    return `
const status = document.getElementById("s")
const canvas = document.getElementById("c")
const say = (m) => { if (status) status.textContent = m }
const manifest = ${JSON.stringify(manifest)}

/*
 * The bundle this document is running, kept so a host that swaps bundles (the
 * cover recorder, a local reload) can tell what is loaded and put it back.
 *
 * Deliberately not on globalThis. The container snapshots the globals it owns
 * and deletes everything else between games, so a global here is swept the
 * moment the next load runs and reads as a game that leaked state.
 */
let loadedSource = null
/* The running engine, once it is up. */
let engine = null

function load(src) {
    return new Promise((ok, no) => {
        const s = document.createElement("script")
        s.src = src; s.onload = ok; s.onerror = () => no(new Error("failed to load " + src))
        document.head.appendChild(s)
    })
}

/*
 * Keep Unity from asking for audio before anyone has touched the page.
 *
 * The container's framework does this, and it is Unity's code rather than
 * ours:
 *
 *     tryToResumeAudioContext = function () {
 *         if (WEBAudio.audioContext.state === "suspended")
 *             WEBAudio.audioContext.resume().catch(...)
 *         else Module.clearInterval(resumeInterval)
 *     }
 *     resumeInterval = Module.setInterval(tryToResumeAudioContext, 400)
 *
 * So it polls every 400ms until it succeeds. Chrome's autoplay policy refuses
 * every attempt made before the page has user activation, and prints a line
 * for each one. Measured on the live site: 47 identical warnings in a 20
 * second load of one cart, 60 in 25 seconds, which was almost everything in
 * the console once the physics warnings went. Nothing is audible either way;
 * the browser was never going to allow it.
 *
 * RESOLVED RATHER THAN REJECTED, which is the part worth being careful about.
 * Unity attaches a .catch that logs "Could not resume audio context", so
 * rejecting would trade a browser warning for one of ours and change nothing.
 * Resolving without calling the real resume leaves the context suspended, so
 * Unity's poll keeps running and costs nothing, and the first gesture resumes
 * for real: the state flips, Unity's next tick clears its own interval, and
 * the patch takes itself off the prototype.
 *
 * On the page rather than in the container because this is about the document
 * Unity boots into, and it has to be in place before the loader runs.
 */
;(function deferAudioUntilGesture() {
    const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext
    if (!Ctx || !Ctx.prototype || typeof Ctx.prototype.resume !== "function") return
    // The last is a host's own word that the gesture came in another of its documents (beside.mjs).
    const EVENTS = ["pointerdown", "mousedown", "touchstart", "keydown", "oj-gesture"]
    const realResume = Ctx.prototype.resume
    const waiting = new Set()
    let activated = false

    Ctx.prototype.resume = function () {
        if (activated) return realResume.call(this)
        waiting.add(this)
        return Promise.resolve()
    }

    function wake() {
        if (activated) return
        activated = true
        Ctx.prototype.resume = realResume
        for (const ctx of waiting) {
            try { realResume.call(ctx) } catch (e) { /* closed, or never started */ }
        }
        waiting.clear()
        for (const type of EVENTS) removeEventListener(type, wake, true)
    }

    // Capture, so a handler that stops propagation cannot hide the gesture.
    for (const type of EVENTS) addEventListener(type, wake, true)
})()

/*
 * Lend Unity focus while the pointer is over the page.
 *
 * UI Toolkit's default event system drops every pointer and wheel event while
 * Application.isFocused is false, on macOS, Windows and Linux (a browser on
 * those counts), and Unity's framework sets that from the window's focus and
 * blur events. So once the page beside this one took focus, the game stopped
 * answering its wheel and hover until it was clicked: measured on
 * play.onejs.com, 75 wheel events reached the canvas after the editor took
 * focus and the preview's ScrollView never moved. A web page answers its
 * wheel without focus, and a game in one should too.
 *
 * A synthetic focus event on the window is what Unity listens to, and it
 * leaves the real focus where it was, so the editor beside a preview keeps
 * the keyboard. The blur goes back when the mouse leaves a page that is
 * still unfocused; a page clicked into meanwhile has real focus and is left
 * alone, and a real blur after it ends the loan, so the next wheel lends
 * again. The wheel lends too, since a Next pill hands focus to the editor with
 * the pointer still on the game and nothing moves before the next wheel.
 */
;(function lendFocusToPointer() {
    let lent = false
    function lend() {
        if (lent || document.hasFocus()) return
        lent = true
        dispatchEvent(new FocusEvent("focus"))
    }
    // A mouse only: a finger or pen leaves when it lifts, before its touchend, and
    // a blur there makes Unity drop the touchend and keep what it dragged held.
    function takeBack(e) {
        if (!lent || e.pointerType !== "mouse") return
        lent = false
        if (!document.hasFocus()) dispatchEvent(new FocusEvent("blur"))
    }
    // The browser's own focus and blur end a loan: Unity has heard the truth.
    // Ours are untrusted, so they do not.
    const settle = (e) => { if (e.isTrusted) lent = false }
    addEventListener("focus", settle, true)
    addEventListener("blur", settle, true)
    addEventListener("pointermove", lend, true)
    addEventListener("wheel", lend, true)
    document.documentElement.addEventListener("pointerleave", takeBack)
})()

/*
 * A gamepad plays the page that has the focus.
 *
 * The browser shows every page on the screen the same gamepads, focused or
 * not, so a cart went on playing while its player typed a comment beside it,
 * and two carts side by side both played. Both readers ask here, Unity for its
 * UI's focus and oj for input.gamepad, so both are answered here: without the
 * focus a gamepad is still there, with nothing pressed and its sticks at rest,
 * since one that vanished would read as pulled out. A button that is down when
 * the focus comes back counts once it has been let go: its press was for
 * something else. A pointer over the page lends Unity the focus above, never this.
 *
 * Asked of the prototype each time, so a test's own gamepad there is heard.
 */
;(function gamepadsFollowFocus() {
    if (typeof Navigator !== "function" || typeof Navigator.prototype.getGamepads !== "function") return
    const all = () => Navigator.prototype.getGamepads.call(navigator)
    const UP = Object.freeze({ pressed: false, touched: false, value: 0 })
    /* A gamepad as the browser gives it, but for these three. */
    const but = (pad, axes, buttons, vibrationActuator) => ({
        id: pad.id, index: pad.index, connected: pad.connected, mapping: pad.mapping, timestamp: pad.timestamp, axes, buttons, vibrationActuator,
    })
    let away = false
    /* "pad/button" for each that was down when the focus came back. */
    let waiting = new Set()
    navigator.getGamepads = () => {
        const pads = Array.from(all())
        if (!document.hasFocus()) {
            away = true
            return pads.map((pad) => pad && but(pad, pad.axes.map(() => 0), pad.buttons.map(() => UP), null))
        }
        const down = new Set(pads.flatMap((pad) => pad ? pad.buttons.flatMap((b, i) => b.pressed ? [pad.index + "/" + i] : []) : []))
        waiting = away ? down : new Set([...waiting].filter((key) => down.has(key)))
        away = false
        if (waiting.size === 0) return pads
        return pads.map((pad) => pad && but(pad, pad.axes, pad.buttons.map((b, i) => waiting.has(pad.index + "/" + i) ? UP : b), pad.vibrationActuator))
    }
    // A page off the screen asks for nothing until it is back, and a rumble would shake on without it.
    addEventListener("blur", () => {
        away = true
        let pads = []
        try { pads = Array.from(all()) } catch { /* a page that may not ask */ }
        for (const pad of pads) { try { pad?.vibrationActuator?.reset?.()?.catch?.(() => {}) } catch { /* one that cannot shake */ } }
    })
})()

${bundle}
${report}
${light}

/*
 * Hands a bundle to the container. Negative means it did not start.
 *
 * Inside flushSync, so the cart's first render has committed when this
 * returns. load() clears the stage and mounts the cart in one call, but React
 * renders a new root concurrently, and a first render that yields leaves Unity
 * a frame of the cleared stage: on a swap into a running container (the
 * editor's Run, ojplay run --watch) that is the old picture blinking out
 * before the new one arrives. Committed in the same call, the next frame Unity
 * draws is the new cart's. A container whose oj surface has no flushSync loads
 * the way it always did. "hand" is another way to hand it over than load() (beside.mjs).
 */
function startGame(source, hand = (code) => globalThis.__ojPlay.load(code, manifest)) {
    // Before the cart runs, since a cart can name its bake in its first render.
    // A container older than the light host has no setLightHost, and the host
    // then hears nothing.
    const container = globalThis.__ojContainer
    if (lightHost !== null && container && typeof container.setLightHost === "function") container.setLightHost(lightHost)
    const flush = globalThis.__ojApi && globalThis.__ojApi.flushSync
    const ms = typeof flush === "function" ? flush(() => hand(source)) : hand(source)
    if (ms >= 0) loadedSource = source
    return ms
}

;(async () => {
    try {
        // Started before the container, not after: the bundle and a 14 MB
        // runtime have no reason to wait for each other.
        const arriving = bundle()
        await load(${JSON.stringify(runtime + "/PlayContainer.loader.js")})
        engine = await createUnityInstance(canvas, {
            dataUrl: ${JSON.stringify(runtime + "/PlayContainer.data")},
            frameworkUrl: ${JSON.stringify(runtime + "/PlayContainer.framework.js")},
            codeUrl: ${JSON.stringify(runtime + "/PlayContainer.wasm")},
            streamingAssetsUrl: ${JSON.stringify(runtime + "/StreamingAssets")},
            companyName: "OneJS", productName: "OneJS Play", productVersion: String(manifest.runtime ?? ""),
        }, (p) => say("loading runtime " + Math.round(p * 100) + "%"))

        say("starting")
        const source = await arriving
        const empty = source === null

        // The container installs __ojPlay once its own app has run.
        const until = Date.now() + 15000
        while (typeof globalThis.__ojPlay === "undefined") {
            if (Date.now() > until) throw new Error("container never became ready")
            await new Promise((r) => setTimeout(r, 50))
        }

        // No game yet: a container kept ready for the next one (beside.mjs).
        if (empty) {
            status && status.remove()
            report("empty", {})
            return
        }

        const ms = startGame(source)
        if (ms < 0) throw new Error("the game failed to start")
        status && status.remove()
        canvas.focus()
        report("ready", { ms })
    } catch (e) {
        say(String(e && e.message ? e.message : e))
        report("error", { message: String(e && e.message ? e.message : e) })
    }
})()
`
}
