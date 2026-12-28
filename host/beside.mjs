/**
 * Two documents for one cart, so its new code can start while its old code runs.
 *
 * A cart's start is one long piece of work on its document's thread, and nothing in that document
 * moves until it is done: a save in `ojplay run --watch` stopped the cheese game for half a second
 * (26 Dec 2026), all of it the cart building its own shop. So the page holds two frames, each with
 * a container. One shows the cart. A save starts the new code in the other, from the state the
 * running cart leaves, and when it has caught up the two change places (src/beside.ts has how).
 *
 * TWO DOCUMENTS OF ONE ORIGIN SHARE ONE THREAD, unless exactly one of them is served with
 * `Document-Isolation-Policy: isolate-and-credentialless` (Chrome 137): then each has its own
 * process, and their storage is still one. With the header on both they share a thread again
 * (measured both ways: 500 ms of work in one cost the other 483 ms, or nothing). So the second
 * frame's address ends in `?apart`, and only that one is served with it. A browser without the
 * header says so (`apart` below), and the page swaps in place as it always did.
 *
 * THE PAGE AROUND THE TWO IS ON ANOTHER ORIGIN, or it shares the first frame's thread: it holds the
 * mouse for a cart that asked for it, and the mouse stood still for half a second at every second
 * save, while new code started in that frame (issue #31). `ojplay run` serves it on a second port with
 * this same header, as two ports are one site and one site's pages share a process without it (504 ms
 * of work in the first frame cost such a page 501 ms without the header, 4 ms with it). The site
 * serves it from a host beside the carts' own, which is one site too, with the header as well. What a cart keeps in the browser belongs to the frames' origin and
 * to the site at the top, and neither has moved. Two names for this machine, `localhost` around
 * `127.0.0.1`, would be two sites, and the saves would be gone.
 *
 * Like the boot (boot.mjs), these are source text a document inlines, since `ojplay run` and the
 * site's editor both need them.
 */

/** The header for the frame at `?apart`, and for a page around the two that is of the frames' site; never for the first frame. */
export const APART = { "document-isolation-policy": "isolate-and-credentialless" }

/** How long the old sound takes to leave and the new one to arrive, in seconds. */
const FADE = 0.06

/**
 * What a frame runs: `containerBoot`'s `bundle` and `report`, and the answers to the words of the
 * page around it, which is at the origin `page` and is the only one heard. A document that can fetch
 * the cart's stored build itself declares `function storedBundle()`, for a page that has none to give
 * (`first()` without a source).
 *
 * Unity connects every sound to `audioContext.destination`, so a volume of ours stands there: a
 * cart nobody sees yet is silent, and a swap is a short crossfade, whatever volumes the cart sets.
 */
export const besideFrame = (page) => String.raw`
const HOST = ${JSON.stringify(page)}
const tell = (type, payload = {}) => parent.postMessage({ source: "oj-frame", type, payload }, HOST)
const volumes = new Set()
let audible = false
;(function volumeBeforeTheSpeakers() {
    const Ctx = globalThis.AudioContext
    if (!Ctx) return
    const own = Object.getOwnPropertyDescriptor(globalThis.BaseAudioContext.prototype, "destination")
    Object.defineProperty(Ctx.prototype, "destination", { configurable: true, get() {
        const real = own.get.call(this)
        if (!this.__ojVolume) {
            const volume = this.createGain()
            volume.gain.value = audible ? 1 : 0
            volume.connect(real)
            Object.defineProperty(this, "__ojVolume", { value: volume })
            volumes.add(volume)
        }
        return this.__ojVolume
    } })
})()
/* Along a quarter circle, so the two together are as loud as either: they are the same sounds, not in step. */
const RISE = Float32Array.from({ length: 33 }, (_, i) => Math.sin(i / 32 * Math.PI / 2))
const FALL = RISE.slice().reverse()
function sound(on) {
    if (audible === on) return
    audible = on
    for (const volume of volumes) {
        volume.gain.cancelScheduledValues(0)
        volume.gain.setValueCurveAtTime(on ? RISE : FALL, volume.context.currentTime, ${FADE})
    }
}

/* Files on their way, so the new code's first frame has what it asked for as it started. */
let asked = 0
let quietSince = 0
let counting = false
;(function countFetches() {
    const real = globalThis.fetch
    globalThis.fetch = function (...args) {
        if (!counting) return real.apply(this, args)
        asked++
        const done = () => { asked--; quietSince = performance.now() }
        const answer = real.apply(this, args)
        // Until the body is in, not only the headers, for a reader that takes it whole.
        answer.then((r) => { const copy = r.body ? r.clone().arrayBuffer() : Promise.resolve(); copy.then(done, done) }, done)
        return answer
    }
})()
/* Two screen refreshes after the last file, since what is made of it is made then. */
const QUIET = 40
/* A cart that goes on asking (a room, a poll) is not waited for longer than this. */
const QUIET_CAP = 4000

/* A cart that is talking to somebody would join a second time, as a second player. */
const sockets = new Set()
;(function countSockets() {
    const Real = globalThis.WebSocket
    if (!Real) return
    globalThis.WebSocket = class extends Real {
        constructor(...args) {
            super(...args)
            sockets.add(this)
            this.addEventListener("close", () => sockets.delete(this))
        }
    }
})()
/*
 * The page holds the mouse for whichever cart shows, so new code does not let it go: a lock belongs
 * to one document, and the next one may ask for its own only in a press.
 */
let locked = false
Object.defineProperty(document, "pointerLockElement", { configurable: true, get: () => locked ? canvas : null })
Element.prototype.requestPointerLock = function () { tell("lock"); return Promise.resolve() }
Document.prototype.exitPointerLock = function () { tell("unlock") }

/* Above this much memory a second one beside it could be more than the tab may have. */
const HEAVY = 2 ** 30
const heavy = () => { try { return engine.Module.HEAPU8.length > HEAVY } catch { return false } }

let first = null
const given = new Promise((ok) => { first = ok })
function bundle() {
    // Before anything of the engine is fetched: a browser without the header has no use for this one.
    if (/[?&]apart\b/.test(location.search) && globalThis.crossOriginIsolated !== true) throw new Error("no thread of its own")
    return given
}
function report(type, payload) {
    const play = globalThis.__ojPlay
    tell(type, { ...payload, apart: globalThis.crossOriginIsolated === true, beside: !!(play && play.beside) })
}

/* What the container records of the pipelines it draws with (PipelinePrewarm.jspre), once its engine's script has run. */
const prewarm = () => globalThis.__ojPrewarm || {}

/* The first error since new code was started: what is wrong with it, if it does not run. */
let wrong = null
for (const level of ["error", "warn", "info", "log"]) {
    const real = console[level]
    console[level] = function (...args) {
        real.apply(console, args)
        const text = args.map((a) => a instanceof Error ? a.stack || a.message : typeof a === "string" ? a : (() => { try { return JSON.stringify(a) } catch { return String(a) } })()).join(" ")
        if (level === "error") wrong ??= text
        tell("console", { level, text })
    }
}
addEventListener("error", (e) => tell("console", { level: "error", text: e.error && e.error.stack || e.message }))
addEventListener("unhandledrejection", (e) => tell("console", { level: "error", text: "Uncaught (in promise) " + (e.reason && e.reason.stack || e.reason) }))

const words = {
    /* The first game, null for a container kept ready, or "stored" for the build this document can fetch. */
    first({ source, stored }) { audible = source !== null; first(stored ? storedBundle() : source) },
    leave() {
        const alone = heavy() || sockets.size > 0
        const left = alone ? null : __ojPlay.beside.leave((frame) => tell("frames", { frames: [frame] }))
        tell("left", { left, touched: !!(navigator.userActivation && navigator.userActivation.hasBeenActive) })
    },
    stay() { __ojPlay.beside.stay() },
    /* What the other cart draws with, compiled before the new one asks for it. */
    prepare({ set }) {
        Promise.race([prewarm().prepare(set), new Promise((ok) => setTimeout(ok, 4000))]).then(() => tell("prepared"), () => tell("prepared"))
    },
    start({ source, left, touched }) {
        if (touched) dispatchEvent(new Event("oj-gesture"))
        const began = performance.now()
        quietSince = began
        counting = true
        wrong = null
        const hear = {
            quiet: () => performance.now() - began > QUIET_CAP || (asked === 0 && performance.now() - quietSince > QUIET),
            onLive: () => { counting = false; if (prewarm().prepared) prewarm().prepared(); tell("live") },
            onBroken: (message) => tell("broken", { message: (wrong ?? message).split("\n")[0] }),
        }
        const ms = startGame(source, (code) => __ojPlay.beside.start(code, manifest, left, hear))
        if (ms < 0) tell("broken", { message: (wrong ?? "the cart failed to start").split("\n")[0] })
        else tell("started", { ms })
    },
    frames({ frames }) {
        // Once this one is shown the focus is here, and the old document letting go of its keys is only that.
        if (audible) for (const frame of frames) frame.calls = frame.calls.filter(([name]) => name !== "blur")
        __ojPlay.beside.take(frames)
    },
    shown({ focus, lock }) { sound(true); if (focus && document.hasFocus()) canvas.focus(); if (lock) words.locked({ on: true }) },
    hidden() { sound(false) },
    end() { __ojPlay.beside.end(); locked = false },
    /* The page has the mouse, or let it go, or the browser would not give it. */
    locked({ on, refused }) {
        locked = on
        document.dispatchEvent(new Event(refused ? "pointerlockerror" : "pointerlockchange"))
    },
    mouse({ type, of }) {
        const Kind = type.startsWith("pointer") ? PointerEvent : type === "wheel" ? WheelEvent : MouseEvent
        canvas.dispatchEvent(new Kind(type, { ...of, bubbles: true, cancelable: true, view: globalThis }))
    },
    /* Another build in this same document, for a browser with one thread for both. */
    swap({ source, keepState }) {
        if (keepState && __ojPlay.keepStateOnSwap) __ojPlay.keepStateOnSwap()
        if (prewarm().mark) prewarm().mark("swap")
        const ms = startGame(source)
        tell("swapped", { ms })
    },
    ask({ name }) {
        const value = name === "alone" ? heavy() || sockets.size > 0
            : name === "pipelines" && prewarm().recorded ? prewarm().recorded()
            : name === "drawn" && prewarm().drawn ? prewarm().drawn() : null
        tell("answer " + name, { value })
    },
}
/* The page gives this frame the keys, and never takes them itself: they may have gone back to the code before "shown" is
   read. A cart that came in while they were elsewhere, or before they arrive, has not had its canvas focused yet. */
addEventListener("focus", () => { if (document.activeElement === null || document.activeElement === document.body) canvas.focus() })
addEventListener("message", (e) => {
    if (e.source !== parent || e.origin !== HOST) return
    const message = e.data
    if (!message || message.source !== "oj-host" || !Object.prototype.hasOwnProperty.call(words, message.type)) return
    words[message.type](message.payload || {})
})
tell("here")
`

/**
 * What the page runs: `makeBeside({ frame, apart, into, hear, relay, warm })`, which opens the
 * frames and answers `{ first, saving, calm, swap, failed, ask, post }`.
 *
 * `frame` is the address of the first frame, and `apart` of the second, which has `apart` in its
 * query, both on one origin that is not the page's own; `into` is the element they go in. `hear(type, payload)` gets what the cart logs
 * ("console"), and `relay(message, shown)` whatever else a frame posts here, with whether it is
 * the one on screen. With `warm` the second container starts soon after the first; without, with
 * the first save, which then takes a container's start longer.
 *
 * The bar fills while new code gets ready, over the longest time of the last few swaps, so it seldom
 * has to wait short of the end. It moves by a transform the browser runs off the page's thread,
 * though the page's thread has nothing to do here either.
 */
export const BESIDE_PAGE = String.raw`
function makeBeside({ frame, apart, into, hear, relay = () => {}, warm = false }) {
    const origin = new URL(frame, location.href).origin
    const LONGEST = 20000
    const opened = new Set()
    let shown = null
    let spare = null
    const took = [500]
    let line = Promise.resolve()
    let began = 0

    const strip = document.createElement("div")
    strip.style.cssText = "position:absolute;left:0;top:0;width:100%;height:6px;z-index:10;pointer-events:none;overflow:hidden;opacity:0;background:rgba(0,0,0,0.45)"
    const fill = document.createElement("div")
    fill.style.cssText = "width:100%;height:100%;background:#ffd65c;transform:scaleX(0);transform-origin:0 50%;will-change:transform"
    strip.append(fill)
    const note = document.createElement("pre")
    note.style.cssText = "position:absolute;left:0;right:0;top:0;margin:0;padding:10px 14px;z-index:11;pointer-events:none;display:none;max-height:45%;overflow:hidden;white-space:pre-wrap;background:rgba(40,12,12,0.92);color:#ffd9d3;font:12px/1.5 ui-monospace,Menlo,monospace"
    into.append(strip, note)

    /*
     * The bar's whole life once, black on the black of a cart that has only just started. The browser
     * makes a pipeline of its own for each new way it lays one picture over another, on the thread that
     * draws, and the cart stood still for it: 50 to 67 ms as the bar first came and again as it went, on Windows.
     */
    function rehearse() {
        strip.style.opacity = "1"
        fill.style.background = "#000"
        fill.animate([{ transform: "scaleX(0)", background: "#000" }, { transform: "scaleX(0.95)", background: "#000" }], { duration: 100, fill: "forwards" })
        setTimeout(() => {
            if (began !== 0) return
            for (const a of fill.getAnimations()) a.cancel()
            fill.style.transform = "scaleX(1)"
            fill.animate([{ background: "#010101" }, { background: "#000" }], { duration: 100 })
            strip.style.opacity = "0"
            strip.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 100 })
        }, 100)
    }
    function fillBar() {
        began = performance.now()
        note.style.display = "none"
        fill.style.background = "#ffd65c"
        for (const a of [...strip.getAnimations(), ...fill.getAnimations()]) a.cancel()
        strip.style.opacity = "1"
        fill.animate([{ transform: "scaleX(0)", background: "#ffd65c" }, { transform: "scaleX(0.95)", background: "#ffd65c" }], { duration: Math.max(...took), easing: "linear", fill: "forwards" })
    }
    function fullBar() {
        if (began === 0) return
        took.push(Math.min(4000, Math.max(200, performance.now() - began)))
        if (took.length > 4 || took[0] === 500) took.shift()
        began = 0
        for (const a of fill.getAnimations()) a.cancel()
        fill.style.transform = "scaleX(1)"
        fill.animate([{ background: "#ffffff" }, { background: "#ffd65c" }], { duration: 150 })
        strip.style.opacity = "0"
        strip.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150, easing: "ease-in" })
    }
    function calm() {
        began = 0
        for (const a of [...strip.getAnimations(), ...fill.getAnimations()]) a.cancel()
        strip.style.opacity = "0"
    }
    function failed(message) {
        calm()
        note.textContent = message
        note.style.display = "block"
    }

    /* The mouse, held here for the cart that shows (the frame's requestPointerLock). */
    const hold = document.createElement("div")
    hold.style.cssText = "position:absolute;inset:0;z-index:0"
    into.append(hold)
    // Given the keys, this document hands them on: the frame it gave them to last may lie underneath, and a frame that is the active one already takes them only after a blur.
    // A moment later, and only if the keys are still here: the browser is not done giving them to this document while it says so, and a frame given them then loses them again.
    let keys = false
    addEventListener("blur", () => { keys = false })
    addEventListener("focus", () => { keys = true; setTimeout(() => { if (keys && shown !== null) { shown.element.blur(); shown.element.focus() } }) })
    const held = () => document.pointerLockElement === hold
    const tellLock = (refused) => { if (shown !== null) shown.say("locked", { on: held(), refused }) }
    document.addEventListener("pointerlockchange", () => tellLock(false))
    document.addEventListener("pointerlockerror", () => tellLock(true))
    const MOUSE = ["button", "buttons", "clientX", "clientY", "screenX", "screenY", "movementX", "movementY", "ctrlKey", "shiftKey", "altKey", "metaKey",
        "detail", "pointerId", "pointerType", "isPrimary", "pressure", "deltaX", "deltaY", "deltaZ", "deltaMode"]
    for (const type of ["pointermove", "pointerdown", "pointerup", "mousemove", "mousedown", "mouseup", "click", "dblclick", "auxclick", "contextmenu", "wheel"]) {
        hold.addEventListener(type, (e) => {
            if (!held() || shown === null) return
            // Nothing of the page's own answers a press meant for a game.
            e.preventDefault()
            shown.say("mouse", { type, of: Object.fromEntries(MOUSE.filter((k) => k in e).map((k) => [k, e[k]])) })
        }, { passive: false })
    }

    /* One frame. Its words are awaited by name, or go to the page. */
    function open(source, address) {
        const element = document.createElement("iframe")
        element.allow = "autoplay; fullscreen; gamepad; clipboard-write; web-share"
        element.style.cssText = "position:absolute;inset:0;width:100%;height:100%;border:0;z-index:1"
        element.src = address
        into.append(element)
        const waiting = []
        const made = {
            element, apart: false, beside: false, frames: null,
            say: (type, payload = {}) => element.contentWindow.postMessage({ source: "oj-host", type, payload }, origin),
            next: (...types) => new Promise((ok, no) => {
                const wait = { types, ok, timer: setTimeout(() => { waiting.splice(waiting.indexOf(wait), 1); no(new Error("the cart did not answer " + types.join(" or ") + " in " + LONGEST / 1000 + " s")) }, LONGEST) }
                waiting.push(wait)
            }),
            close() {
                opened.delete(made)
                removeEventListener("message", listen)
                element.remove()
            },
        }
        function listen(e) {
            if (e.source !== element.contentWindow || e.origin !== origin || !e.data) return
            if (e.data.source !== "oj-frame") return relay(e.data, made === shown)
            const { type, payload } = e.data
            if (type === "here") made.say("first", { source, stored: source === undefined })
            if (type === "ready" || type === "empty") { made.apart = payload.apart; made.beside = payload.beside }
            if (type === "frames") { if (made.frames) made.frames(payload); return }
            if (type === "console") return hear(type, payload)
            if (type === "lock" || type === "unlock") {
                if (made !== shown) return
                if (type === "unlock") { if (held()) document.exitPointerLock() }
                else if (held()) tellLock(false)
                else { const answer = hold.requestPointerLock(); if (answer) answer.catch(() => {}) }
                return
            }
            const wait = waiting.find((w) => w.types.includes(type))
            if (wait) { waiting.splice(waiting.indexOf(wait), 1); clearTimeout(wait.timer); wait.ok({ type, ...payload }) }
        }
        opened.add(made)
        addEventListener("message", listen)
        return made
    }
    /*
     * Where a frame is: "shown", "under" it, or "ready", over it and too faint to see. A frame of
     * another process that is wholly covered is not drawn, and Chrome then gives it one refresh a
     * second, so new code that waited covered would come in a second late (measured 1,017 ms).
     */
    const put = (made, where) => {
        made.element.tabIndex = where === "shown" ? 0 : -1
        const style = made.element.style
        style.zIndex = where === "ready" ? 3 : where === "shown" ? 2 : 1
        style.opacity = where === "ready" ? "0.002" : "1"
        style.pointerEvents = where === "shown" ? "auto" : "none"
    }

    /* The container kept ready behind the one that shows. */
    let alone = false
    let starting = null
    let coming = null
    /* Resolves to it once it is up, or to null when new code has to go in place. */
    function keepSpare() {
        if (alone || shown === null) return Promise.resolve(null)
        if (spare !== null) return Promise.resolve(spare)
        return coming ??= openSpare().finally(() => { coming = null })
    }
    async function openSpare() {
        if (!shown.beside) { alone = true; return null }
        if (await ask("alone")) return null
        const made = open(null, apart)
        put(made, "under")
        const ready = await made.next("empty", "error").then(({ type }) => type === "empty" && made.apart, () => false)
        if (ready) {
            spare = made
            prepare()
            // Laid over the cart for a moment now, for the reason the bar is rehearsed.
            put(made, "ready")
            setTimeout(() => { if (spare === made && starting !== made) put(made, "under") }, 150)
            return made
        }
        alone = true
        made.close()
        return null
    }

    /*
     * The shown cart's shaders and pipelines, made in the spare before the new code needs them. The
     * graphics process draws both documents on one thread, and there a first frame made them all at
     * once: 0.6 to 1.4 s of stopped picture on Windows, in the cart that was still running too.
     */
    let preparing = Promise.resolve()
    /* Until the cart that has just left the screen is told to end: a start sent before that would be ended with it. */
    let ending = Promise.resolve()
    function prepare() {
        return preparing = preparing.then(async () => {
            if (spare === null) return
            const set = await ask("drawn")
            if (set === null || set.pipes.length + set.computes.length === 0) return
            const done = spare.next("prepared")
            spare.say("prepare", { set })
            await done
        }).catch(() => {})
    }

    async function ask(name) {
        const answer = shown.next("answer " + name)
        shown.say("ask", { name })
        return (await answer).value
    }

    async function inPlace(source, keepState) {
        const answer = shown.next("swapped")
        shown.say("swap", { source, keepState })
        const { ms } = await answer
        if (ms < 0) throw new Error("the cart failed to start")
        return ms
    }

    async function swapNow(source, keepState) {
        if (began === 0) fillBar()
        const from = began
        await ending
        const next = keepState ? await keepSpare() : null
        if (next === null) return inPlace(source, keepState)
        await prepare()
        const old = shown
        const leaving = old.next("left")
        old.say("leave")
        const { left, touched } = await leaving
        if (left === null) return inPlace(source, keepState)
        old.frames = (payload) => next.say("frames", payload)
        starting = next
        put(next, "ready")
        try {
            const outcome = next.next("live", "broken")
            next.say("start", { source, left, touched })
            const { type, message } = await outcome
            if (type === "broken") throw new Error(message)
        } catch (error) {
            old.frames = null
            starting = null
            put(next, "under")
            old.say("stay")
            next.say("end")
            throw error
        }
        // A save in another window leaves the keys with a standalone cart. In the editor they may have moved to the code meanwhile.
        const focus = document.activeElement === old.element && (window === window.top || document.hasFocus())
        put(next, "shown")
        if (focus) next.element.focus()
        put(old, "under")
        next.say("shown", { focus, lock: held() })
        old.say("hidden")
        shown = next
        spare = old
        starting = null
        // The old picture and sound are gone by then. Its keys went over with the focus, but for a frame or two
        // the browser still gives a click to the cart that was on top, and the keys with it.
        ending = new Promise((ok) => setTimeout(() => {
            if (document.activeElement === old.element && document.hasFocus()) shown.element.focus()
            old.frames = null
            old.say("end")
            ok()
        }, 150))
        return Math.round(performance.now() - from)
    }

    return {
        /** The cart's first start, from its source or, without one, the build its frame can fetch. Resolves to its ms. */
        async first(source) {
            shown = open(source, frame)
            put(shown, "shown")
            const { type, ms, message } = await shown.next("ready", "error")
            if (type === "error") throw new Error(message)
            if (began === 0) rehearse()
            if (warm) setTimeout(keepSpare, 500)
            return ms
        },
        /** A save has been seen, and its build is on its way: the bar starts. */
        saving() { fillBar(); keepSpare().then(prepare) },
        /** A save is likely soon: the second container starts, unless it has. */
        soon() { keepSpare() },
        /** Swaps new code in. One at a time; resolves to the ms it took, from the save when saving() was called. */
        swap(source, keepState = true) {
            const mine = line.then(() => swapNow(source, keepState))
            line = mine.then(fullBar, (error) => failed(error.message))
            return mine
        },
        /** The build or the start failed: says so over the cart, which runs on. */
        failed,
        /** The save came to nothing, and somebody else says so. */
        calm,
        /** Hands a message of the page's own to the cart on screen, or to both frames. */
        post(message, both = false) {
            for (const made of both ? opened : shown === null ? [] : [shown]) made.element.contentWindow.postMessage(message, origin)
        },
        /** Asks the shown cart's frame for something it holds ("pipelines"). */
        ask,
    }
}
`
