/**
 * `record(kind, fields)`: what happens in a cart, timed, for a tool that
 * records a playtest beside the person's voice.
 *
 *     import { record } from "oj"
 *     record("hit", { from: "enemy:4", to: "player", damage: 31 })
 *     record.pick((x, y) => whatIsAt(x, y))
 *
 * The cart only produces. Where the events go is the host's: the sandbox
 * document on the OJPlay page defines a receiver while a recorder is
 * listening (PlaySite routes/sandbox.ts, recordTap), and the play page passes
 * them on (PlaySite components/stage-script.ts). With no receiver (a page
 * nobody records, the editor, a cart in Unity after eject) a call returns at
 * once, so a record left in a loop costs a function call.
 *
 * An event is `{ t, kind, ...fields }`. `t` is the frame's performance.now(),
 * the clock the cart's own marks use; the page names its origin once. Fields
 * are copied as JSON when recorded, so a value changed after the call is
 * recorded as it was, and anything JSON cannot hold (a function, a C# object)
 * is left out.
 *
 * `record.pick(fn)` answers "what is under this point" for the recorder: the
 * point is 0 to 1 across and down the cart's window, from its top left, and
 * `fn` returns what is there, top first, or null. One pick at a time; it
 * returns a function that takes it back.
 *
 * `record.on()` says whether a recorder listens now, for a cart that would
 * gather something only to record it: check it, and skip the work when off.
 */

/** One thing that happened, on the cart's clock. */
export interface RecordEvent {
    t: number
    kind: string
    [field: string]: unknown
}

/** One thing under a point, top first. Only `id` and `kind` are required. */
export interface RecordHit {
    /** Stable for the run, the same id in events and answers. */
    id: string
    /** "actor", "prop", "ui", "ground", "item", or the cart's own. */
    kind: string
    name?: string
    /** A world position, if it has one. */
    pos?: number[]
    /** Where it is in the window: x, y, width, height, each 0 to 1 from the top left. */
    screen?: number[]
    parent?: string
    state?: Record<string, unknown>
}

/** What a cart answers for a point: x and y 0 to 1 from the window's top left. */
export type RecordPick = (x: number, y: number) => RecordHit[] | null | undefined

/** Where the events go. The real one is `defaultHost`; tests step their own. */
export interface RecordHost {
    /** The recorder's receiver, or null when nobody records. */
    sink(): ((events: RecordEvent[]) => void) | null
    /** Runs `flush` once, as the task that recorded ends. */
    schedule(flush: () => void): void
    /** The cart's clock, in milliseconds. */
    now(): number
}

/** The most events a task may queue; past it they are counted, not kept. */
const MAX_QUEUE = 1000
/** The longest kind; a kind is a short name ("hit", "quest.done"). */
const MAX_KIND = 64
/** One event's fields as JSON, at most. */
const MAX_EVENT_BYTES = 16 * 1024
/** The most hits one answer carries. */
const MAX_HITS = 8

/** A JSON copy of `v`, or undefined when it has none or is too big. */
function plain(v: unknown): unknown {
    if (v === undefined) return undefined
    let text: string | undefined
    try {
        text = JSON.stringify(v)
    } catch {
        return undefined
    }
    if (text === undefined || text.length > MAX_EVENT_BYTES) return undefined
    return JSON.parse(text)
}

export interface Recorder {
    record(kind: string, fields?: Record<string, unknown>): void
    pick(fn: RecordPick): () => void
    /** The pick's answer for a point, copied as JSON; null with no pick, or none there. */
    under(x: number, y: number): RecordHit[] | null
    /** True while a cart has a pick. */
    picks(): boolean
}

export function createRecord(host: RecordHost): Recorder {
    let queue: RecordEvent[] = []
    let scheduled = false
    let dropped = 0
    let pickFn: RecordPick | null = null

    function flush(): void {
        scheduled = false
        const sink = host.sink()
        const events = queue
        queue = []
        if (dropped > 0) {
            events.push({ t: host.now(), kind: "log", level: "warn", text: `${dropped} recorded events were dropped: more than ${MAX_QUEUE} in one task.` })
            dropped = 0
        }
        if (!sink || events.length === 0) return
        try {
            sink(events)
        } catch {
            // The receiver went away mid-flush; the cart goes on.
        }
    }

    return {
        record(kind, fields) {
            if (host.sink() === null) return
            if (typeof kind !== "string" || kind === "" || kind.length > MAX_KIND) return
            if (queue.length >= MAX_QUEUE) {
                dropped++
                return
            }
            const copy = fields === undefined ? {} : plain(fields)
            const own = copy !== null && typeof copy === "object" && !Array.isArray(copy) ? copy as Record<string, unknown> : {}
            queue.push({ ...own, t: host.now(), kind })
            if (!scheduled) {
                scheduled = true
                host.schedule(flush)
            }
        },
        pick(fn) {
            pickFn = fn
            return () => {
                if (pickFn === fn) pickFn = null
            }
        },
        under(x, y) {
            if (!pickFn || !Number.isFinite(x) || !Number.isFinite(y)) return null
            let hits: unknown
            try {
                hits = pickFn(Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y)))
            } catch {
                return null
            }
            if (!Array.isArray(hits)) return null
            const out: RecordHit[] = []
            for (const hit of hits.slice(0, MAX_HITS)) {
                const copy = plain(hit) as RecordHit | undefined
                if (copy && typeof copy === "object" && typeof copy.id === "string" && typeof copy.kind === "string") out.push(copy)
            }
            return out.length > 0 ? out : null
        },
        picks: () => pickFn !== null,
    }
}

const clock = (): number => (typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now())

/**
 * The recorder's receiver is a global the sandbox document defines while,
 * and only while, a recorder listens (PlaySite routes/sandbox.ts). Read per
 * call, so a cart that starts first still finds it.
 */
const defaultHost: RecordHost = {
    sink() {
        const sink = (globalThis as { __ojRecord?: unknown }).__ojRecord
        return typeof sink === "function" ? sink as (events: RecordEvent[]) => void : null
    },
    schedule(flush) {
        if (typeof queueMicrotask === "function") queueMicrotask(flush)
        else setTimeout(flush, 0)
    },
    now: clock,
}

const recorder = createRecord(defaultHost)

// The sandbox asks the cart's pick through these. Not enumerable, so no part
// of what a cart sees.
Object.defineProperty(globalThis, "__ojRecordUnder", {
    value: (x: number, y: number) => recorder.under(x, y),
    configurable: true,
})
Object.defineProperty(globalThis, "__ojRecordPicks", {
    value: () => recorder.picks(),
    configurable: true,
})

/**
 * Records what happened in the cart, for a tool recording the playtest
 * (Magerie's voice notes, say). Free when nothing records.
 *
 *     record("quest", { id: "q:417", state: "done" })
 */
export function record(kind: string, fields?: Record<string, unknown>): void {
    recorder.record(kind, fields)
}

/**
 * Answers "what is under this point" while a recorder listens: x and y are 0
 * to 1 from the window's top left; return what is there, top first, or null.
 * Returns a function that takes the pick back.
 */
record.pick = (fn: RecordPick): (() => void) => recorder.pick(fn)

/** True while a recorder listens: a cart can skip gathering what it would only record. */
record.on = (): boolean => defaultHost.sink() !== null
