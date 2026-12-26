/**
 * The page's half of `ojplay film`: a clock that only goes when it is told to, and the cart's sound
 * rendered along with it.
 *
 * Everything in the page asks one of a few things for the time: `performance.now`, `Date`, a timer or
 * `requestAnimationFrame`. All of them are the clock's here, so Unity, the cart, its animations and its
 * physics move exactly one frame a step, however long the step takes to draw and to keep. Until
 * `freeze` the clock is the real one, and the container and the cart load as they always do.
 *
 * The sound is the cart's own graph, not a recording: an AudioContext made in the page is an
 * OfflineAudioContext, which renders up to the clock at every step. A sound a frame starts is
 * heard at that frame, within the 128 samples a graph renders at a time.
 *
 * Runs before anything else in the document, in the page, so it uses nothing from outside itself.
 */
/* global requestAnimationFrame, reportError */
export function installFilm({ minutes }) {
    const RATE = 48000
    const real = {
        raf: requestAnimationFrame.bind(globalThis),
        now: performance.now.bind(performance),
        setTimeout: setTimeout.bind(globalThis),
        clearTimeout: clearTimeout.bind(globalThis),
        Date,
    }
    const epoch = real.Date.now() - real.now()

    let frozen = false
    let base = 0 // where the clock stood when it froze, moved on by the waits that are nobody's frame
    let fps = 60
    let n = 0 // frames stepped since
    const now = () => frozen ? base + n * 1000 / fps : real.now()

    performance.now = now
    globalThis.Date = new Proxy(real.Date, {
        construct: (target, args, as) => Reflect.construct(target, args.length === 0 ? [Math.floor(epoch + now())] : args, as),
        apply: (target) => new target(Math.floor(epoch + now())).toString(),
        get: (target, key) => key === "now" ? () => Math.floor(epoch + now()) : Reflect.get(target, key),
    })

    // One callback that throws is an error in the console and not the end of the frame, as in any page.
    const call = (fn, args) => { try { fn(...args) } catch (error) { reportError(error) } }

    let lastId = 0
    const frames = new Map()
    globalThis.requestAnimationFrame = (fn) => { frames.set(++lastId, fn); return lastId }
    globalThis.cancelAnimationFrame = (id) => { frames.delete(id) }
    const frame = () => {
        // What was asked for by now. One asked for meanwhile is the next frame's, and one cancelled meanwhile is nobody's.
        for (const id of [...frames.keys()]) {
            const fn = frames.get(id)
            if (frames.delete(id)) call(fn, [now()])
        }
    }
    ;(function beat() {
        if (!frozen) frame()
        real.raf(beat)
    })()

    const timers = new Map()
    const set = (fn, ms, every, args) => {
        if (typeof fn !== "function") throw new TypeError("a film's timer takes a function")
        const wait = Math.max(0, Number(ms) || 0), id = ++lastId
        timers.set(id, { fn, args, due: now() + wait, every: every ? Math.max(1, wait) : 0 })
        arm(id, wait)
        return id
    }
    // A timer that waits for nothing is how a page yields, and it runs whether or not the clock goes.
    const arm = (id, wait) => real.setTimeout(() => { if (!frozen || wait === 0) fire(id) }, wait)
    const fire = (id) => {
        const timer = timers.get(id)
        if (timer === undefined) return
        if (timer.every > 0) {
            timer.due += timer.every
            if (!frozen) arm(id, timer.every)
        } else timers.delete(id)
        call(timer.fn, timer.args)
    }
    globalThis.setTimeout = (fn, ms, ...args) => set(fn, ms, false, args)
    globalThis.setInterval = (fn, ms, ...args) => set(fn, ms, true, args)
    globalThis.clearTimeout = globalThis.clearInterval = (id) => { timers.delete(id) }
    const ring = () => {
        // In the order they were due, one that a timer sets included.
        for (let left = 10000; left > 0; left--) {
            let next = null
            for (const [id, timer] of timers) if (timer.due <= now() && (next === null || timer.due < timers.get(next).due)) next = id
            if (next === null) return
            fire(next)
        }
    }

    const contexts = []
    const Offline = globalThis.OfflineAudioContext
    function FilmedContext() {
        const context = new Offline(2, Math.ceil(minutes * 60 * RATE), RATE)
        contexts.push({ context, from: n, rendered: null })
        // It runs as far as the page can tell. The clock is what holds it.
        Object.defineProperty(context, "state", { get: () => "running" })
        for (const name of ["resume", "suspend", "close"]) Object.defineProperty(context, name, { value: async () => {} })
        return context
    }
    if (Offline) globalThis.AudioContext = globalThis.webkitAudioContext = FilmedContext

    /** Renders every context's sound up to the clock. */
    const hear = async () => {
        for (const c of contexts) {
            const to = (n - c.from) / fps
            if (to <= 0) continue
            if (to >= minutes * 60) throw new Error(`the film ran past ${minutes} minutes of the cart's time`)
            const there = Offline.prototype.suspend.call(c.context, to)
            if (c.rendered === null) c.rendered = Offline.prototype.startRendering.call(c.context)
            else await Offline.prototype.resume.call(c.context)
            await there
        }
    }

    const drawn = () => new Promise((done) => real.raf(() => done()))
    // Its own task, and after what a frame left to run once it is over (React's effects do that).
    const channel = new MessageChannel()
    const waiting = []
    channel.port1.onmessage = () => waiting.shift()()
    const task = () => new Promise((done) => { waiting.push(done); channel.port2.postMessage(0) })

    const advance = () => { n++; ring(); frame() }

    /**
     * Lets a cart that waits for its programs to compile have the real time that takes. It stands still
     * meanwhile, so these are not frames of the film.
     */
    const settle = async () => {
        let last = real.now()
        while (globalThis.__ojPlay?.runtime?.oj.holding === true) {
            await drawn()
            const at = real.now()
            base += at - last
            last = at
            ring()
            frame()
        }
    }

    let filmed = [] // [first frame, one past the last], of the frames the film shows
    const keep = () => {
        const last = filmed.at(-1)
        if (last && last[1] === n - 1) last[1] = n
        else filmed.push([n - 1, n])
    }

    let sound = null
    Object.defineProperty(globalThis, "__ojFilm", { value: {
        /** Stops the clock where it is. From here on it goes one frame of `perSecond` a step. */
        freeze(perSecond) {
            fps = perSecond
            base = real.now()
            frozen = true
        },
        /** One frame, drawn on the screen when this resolves. */
        async step() {
            await settle()
            await drawn().then(advance)
            keep()
            await task()
            await hear()
        },
        /** `count` frames nobody looks at, as fast as they run. */
        async skip(count) {
            for (let i = 0; i < count; i++) {
                await settle()
                // A real frame now and then, or what is drawn piles up in front of the GPU.
                await (i % 8 === 7 ? drawn() : task())
                advance()
                await task()
                await hear()
            }
        },
        /** Ends the sound and says how many samples of it the film has: 0 for a silent one. */
        async listen() {
            const buffers = []
            for (const c of contexts) {
                if (c.rendered === null) continue
                await Offline.prototype.resume.call(c.context)
                buffers.push({ from: c.from, buffer: await c.rendered })
            }
            const at = (f) => Math.round(f * RATE / fps)
            const length = filmed.reduce((sum, [from, to]) => sum + at(to) - at(from), 0)
            sound = new Int16Array(length * 2)
            let loudest = 0
            for (let way = 0; way < 2; way++) {
                let out = 0
                for (const [from, to] of filmed) {
                    for (let i = at(from); i < at(to); i++, out++) {
                        let v = 0
                        for (const { from: begun, buffer } of buffers) v += buffer.getChannelData(way)[i - at(begun)] ?? 0
                        const sample = Math.round(Math.max(-1, Math.min(1, v)) * 32767)
                        sound[out * 2 + way] = sample
                        loudest = Math.max(loudest, Math.abs(sample))
                    }
                }
            }
            return loudest === 0 ? 0 : length
        },
        /** `count` samples of it from `from`, both ways, 16 bits each, as base64. */
        samples(from, count) {
            const bytes = new Uint8Array(sound.buffer, from * 4, Math.min(count, sound.length / 2 - from) * 4)
            let binary = ""
            for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
            return btoa(binary)
        },
    } })
}

/** The script a document runs first to be filmed. */
export const filmScript = (options) => `(${installFilm})(${JSON.stringify(options)})`
