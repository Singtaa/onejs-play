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
 * `record.pickPath(fn)` answers "what did this stroke go round" (a ring) or
 * "go over" (a line): the stroke's points 0 to 1 of the window, and `fn`
 * returns each thing with its `share` of the ring's area and whether it is
 * `inside` whole. A cart that can render a frame of ids does it there. With
 * no pickPath, the cart's `record.pick` answers it: sampled on a grid inside
 * the ring (along a line), each thing's share the part of the samples it was
 * on top at.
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

/** One thing a stroke went round or over, ranked by its share. */
export interface RecordPathHit extends RecordHit {
    /** The part of the ring's area (a line's length) it covers on screen, 0 to 1. */
    share: number
    /** "whole" when all of it that shows is inside the ring, else "part". */
    inside: "whole" | "part"
    /** For what has no single identity (grass blades, leaves): its batch and how many of it are inside. */
    group?: { kind: string; count: number; [field: string]: unknown }
}

/** A ring (a closed loop: what is inside) or a line (what it passes over). */
export type RecordShape = "ring" | "line"

/** What a cart answers for a stroke: its points, each [x, y] 0 to 1 from the window's top left. */
export type RecordPathPick = (path: number[][], shape: RecordShape) => RecordPathHit[] | null | undefined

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
/** The most hits one answer carries; a path's. */
const MAX_HITS = 8
const MAX_PATH_HITS = 16
/** A path's most points, as the recorder sends it. */
const MAX_PATH_POINTS = 64
/** A ring sampled with a point pick: a grid this many a side over its box; a line, this many along it. */
const RING_GRID = 12
const LINE_SAMPLES = 48
/** Under this share a thing is left out. */
const LEAST_SHARE = 0.02
/** A cart's own path answer is read this far at most (every grass blade, say) before it is copied and ranked. */
const MOST_PATH_READ = 256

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
    pickPath(fn: RecordPathPick): () => void
    /** The pick's answer for a point, copied as JSON; null with no pick, or none there. */
    under(x: number, y: number): RecordHit[] | null
    /** What a stroke went round or over, ranked, copied as JSON: the path pick's, else sampled with the point pick. */
    underPath(path: number[][], shape: RecordShape): RecordPathHit[] | null
    /** True while a cart has a pick of either kind. */
    picks(): boolean
}

/** Whether (x, y) is inside the closed polygon `ring` (even-odd). */
function insideRing(ring: number[][], x: number, y: number): boolean {
    let inside = false
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i], [xj, yj] = ring[j]
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
    }
    return inside
}

/** Where a ring's point pick is asked: grid cells' middles inside it. A line's: evenly along it. */
function samplesOf(path: number[][], shape: RecordShape): number[][] {
    if (shape === "ring") {
        const xs = path.map((p) => p[0]), ys = path.map((p) => p[1])
        const x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0, h = Math.max(...ys) - y0
        const out: number[][] = []
        for (let j = 0; j < RING_GRID; j++) {
            for (let i = 0; i < RING_GRID; i++) {
                const x = x0 + ((i + 0.5) / RING_GRID) * w, y = y0 + ((j + 0.5) / RING_GRID) * h
                if (insideRing(path, x, y)) out.push([x, y])
            }
        }
        return out
    }
    const lengths = [0]
    for (let i = 1; i < path.length; i++) lengths.push(lengths[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]))
    const total = lengths[lengths.length - 1]
    if (total <= 0) return [path[0]]
    const out: number[][] = []
    let seg = 1
    for (let k = 0; k < LINE_SAMPLES; k++) {
        const at = ((k + 0.5) / LINE_SAMPLES) * total
        while (seg < path.length - 1 && lengths[seg] < at) seg++
        const a = path[seg - 1], b = path[seg], span = lengths[seg] - lengths[seg - 1]
        const f = span > 0 ? (at - lengths[seg - 1]) / span : 0
        out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f])
    }
    return out
}

export function createRecord(host: RecordHost): Recorder {
    let queue: RecordEvent[] = []
    let scheduled = false
    let dropped = 0
    let pickFn: RecordPick | null = null
    let pathFn: RecordPathPick | null = null

    /** A point pick's hits, copied and checked; null when none. */
    const pickAt = (x: number, y: number): RecordHit[] | null => {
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
    }

    /** A ring's answer from the point pick: the thing on top at each sample, counted. */
    const sampled = (path: number[][], shape: RecordShape): RecordPathHit[] | null => {
        // Only where the window shows: a stroke run past its edge is shared out over the part inside it.
        const samples = samplesOf(path, shape).filter(([x, y]) => x >= 0 && x <= 1 && y >= 0 && y <= 1)
        if (samples.length === 0) return null
        const tops = new Map<string, { hit: RecordHit; n: number }>()
        for (const [x, y] of samples) {
            const top = pickAt(x, y)?.[0]
            if (!top) continue
            const had = tops.get(top.id)
            if (had) had.n++
            else tops.set(top.id, { hit: top, n: 1 })
        }
        const out: RecordPathHit[] = []
        for (const { hit, n } of tops.values()) {
            const share = n / samples.length
            // Whole when its box on screen is known and every corner of it is inside the ring.
            const b = hit.screen
            const whole = shape === "ring" && Array.isArray(b) && b.length === 4
                && [[b[0], b[1]], [b[0] + b[2], b[1]], [b[0], b[1] + b[3]], [b[0] + b[2], b[1] + b[3]]].every(([x, y]) => insideRing(path, x, y))
            out.push({ ...hit, share, inside: whole ? "whole" : "part" })
        }
        return out.length > 0 ? out : null
    }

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
        pickPath(fn) {
            pathFn = fn
            return () => {
                if (pathFn === fn) pathFn = null
            }
        },
        under: pickAt,
        underPath(path, shape) {
            if (!Array.isArray(path) || (shape !== "ring" && shape !== "line")) return null
            const points = path.slice(0, MAX_PATH_POINTS)
                .filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))
                .map((p) => [Number(p[0]), Number(p[1])])
            if (points.length < 2) return null
            let hits: unknown
            if (pathFn) {
                try {
                    hits = pathFn(points, shape)
                } catch {
                    return null
                }
            } else {
                hits = sampled(points, shape)
            }
            if (!Array.isArray(hits)) return null
            const out: RecordPathHit[] = []
            for (const hit of hits.slice(0, MOST_PATH_READ)) {
                const copy = plain(hit) as RecordPathHit | undefined
                if (!copy || typeof copy !== "object" || typeof copy.id !== "string" || typeof copy.kind !== "string") continue
                if (typeof copy.share !== "number" || !Number.isFinite(copy.share)) continue
                // One format whoever answered: 0 to 1 to two places, and nothing under 2% (the App Link's 9.3).
                copy.share = Math.round(Math.min(1, Math.max(0, copy.share)) * 100) / 100
                if (copy.share < LEAST_SHARE) continue
                if (copy.inside !== "whole") copy.inside = "part"
                out.push(copy)
            }
            out.sort((a, b) => b.share - a.share)
            return out.length > 0 ? out.slice(0, MAX_PATH_HITS) : null
        },
        picks: () => pickFn !== null || pathFn !== null,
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
Object.defineProperty(globalThis, "__ojRecordUnderPath", {
    value: (path: number[][], shape: RecordShape) => recorder.underPath(path, shape),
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

/**
 * Answers "what did this stroke go round (a ring) or over (a line)" while a
 * recorder listens: the stroke's points [x, y] 0 to 1 of the window; return
 * each thing with its share and whether it is inside whole, largest first
 * (past 256 the rest are not read), or null. Without
 * it, record.pick answers, sampled across the ring. Returns a function that
 * takes it back.
 */
record.pickPath = (fn: RecordPathPick): (() => void) => recorder.pickPath(fn)

/** True while a recorder listens: a cart can skip gathering what it would only record. */
record.on = (): boolean => defaultHost.sink() !== null
