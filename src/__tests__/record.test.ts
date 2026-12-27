import { describe, it, expect, afterEach } from "vitest"
import { createRecord, record, type RecordAttached, type RecordEvent, type RecordMoment } from "../record"
import * as oj from "../index"

/** A host whose tasks and clock are stepped by hand, keeping what reached the recorder. */
function host(listening = true) {
    const batches: RecordEvent[][] = []
    let pending: (() => void) | null = null
    let scheduled = 0
    let now = 1000
    let on = listening
    const recorder = createRecord({
        sink: () => (on ? (events) => { batches.push(events) } : null),
        schedule: (flush) => { scheduled++; pending = flush },
        now: () => now,
    })
    const task = () => { const f = pending; pending = null; f?.() }
    return {
        recorder, batches, task,
        scheduled: () => scheduled,
        tick: (ms: number) => { now += ms },
        listen: (v: boolean) => { on = v },
    }
}

describe("record", () => {
    it("sends a task's events as one batch, each timed by the cart's clock, its fields as they were", () => {
        const h = host()
        const hp = { value: 40 }
        h.recorder.record("hit", { from: "enemy:4", damage: 31, hp })
        hp.value = 9
        h.tick(16)
        h.recorder.record("quest", { id: "q:2", state: "done" })
        expect(h.scheduled()).toBe(1)
        expect(h.batches).toEqual([])
        h.task()
        expect(h.batches).toEqual([[
            { t: 1000, kind: "hit", from: "enemy:4", damage: 31, hp: { value: 40 } },
            { t: 1016, kind: "quest", id: "q:2", state: "done" },
        ]])
    })

    it("does nothing while nobody records: no copy, no task", () => {
        const h = host(false)
        let read = 0
        h.recorder.record("hit", { get damage() { read++; return 1 } })
        expect(read).toBe(0)
        expect(h.scheduled()).toBe(0)
        h.listen(true)
        h.recorder.record("hit", { damage: 2 })
        h.task()
        expect(h.batches).toEqual([[{ t: 1000, kind: "hit", damage: 2 }]])
    })

    it("keeps its own t and kind over a field of the same name, and leaves out what JSON cannot hold", () => {
        const h = host()
        h.recorder.record("move", { t: 5, kind: "other", fn: () => 1, pos: [1, 2, 3] })
        h.task()
        expect(h.batches[0]).toEqual([{ t: 1000, kind: "move", pos: [1, 2, 3] }])
    })

    it("refuses an empty or overlong kind, and a field set too big to send", () => {
        const h = host()
        h.recorder.record("", { a: 1 })
        h.recorder.record("k".repeat(65), { a: 1 })
        h.recorder.record("big", { text: "x".repeat(20000) })
        h.task()
        expect(h.batches).toEqual([[{ t: 1000, kind: "big" }]])
    })

    it("counts what one task queues past its cap and says so, instead of growing", () => {
        const h = host()
        for (let i = 0; i < 1005; i++) h.recorder.record("tick", { i })
        h.task()
        const batch = h.batches[0]!
        expect(batch.length).toBe(1001)
        expect(batch[999]).toEqual({ t: 1000, kind: "tick", i: 999 })
        expect(batch[1000]!.kind).toBe("log")
        expect(String(batch[1000]!.text)).toContain("5 recorded events were dropped")
    })

    it("drops a batch whose recorder stopped listening before the task ended", () => {
        const h = host()
        h.recorder.record("hit", { damage: 1 })
        h.listen(false)
        h.task()
        expect(h.batches).toEqual([])
    })
})

describe("record.pick", () => {
    it("answers a point with the cart's hits, top first, copied and capped", () => {
        const h = host()
        expect(h.recorder.picks()).toBe(false)
        expect(h.recorder.under(0.5, 0.5)).toBe(null)
        const seen: number[][] = []
        const off = h.recorder.pick((x, y) => {
            seen.push([x, y])
            return [
                { id: "ui:bar", kind: "ui", name: "Health bar", fn: () => 1 },
                { id: "enemy:4", kind: "actor", name: "Boar", pos: [12, 0, -40] },
                { kind: "no id" } as never,
                ...Array.from({ length: 10 }, (_, i) => ({ id: `prop:${i}`, kind: "prop" })),
            ]
        })
        expect(h.recorder.picks()).toBe(true)
        const hits = h.recorder.under(1.4, -0.2)!
        expect(seen).toEqual([[1, 0]])
        expect(hits[0]).toEqual({ id: "ui:bar", kind: "ui", name: "Health bar" })
        expect(hits[1]).toEqual({ id: "enemy:4", kind: "actor", name: "Boar", pos: [12, 0, -40] })
        expect(hits.length).toBe(7)
        off()
        expect(h.recorder.picks()).toBe(false)
    })

    it("answers null for nothing there, a pick that throws, or a point that is not a number", () => {
        const h = host()
        h.recorder.pick(() => [])
        expect(h.recorder.under(0.1, 0.1)).toBe(null)
        h.recorder.pick(() => { throw new Error("no scene yet") })
        expect(h.recorder.under(0.1, 0.1)).toBe(null)
        h.recorder.pick(() => [{ id: "a", kind: "prop" }])
        expect(h.recorder.under(Number.NaN, 0.1)).toBe(null)
    })

    it("lets a later pick replace an earlier one, and an old take-back leave the new one alone", () => {
        const h = host()
        const offA = h.recorder.pick(() => [{ id: "a", kind: "prop" }])
        h.recorder.pick(() => [{ id: "b", kind: "prop" }])
        offA()
        expect(h.recorder.under(0.5, 0.5)).toEqual([{ id: "b", kind: "prop" }])
    })
})

describe("record.pickPath: what a stroke went round", () => {
    /** A loop round (cx, cy), radius r, 0 to 1 of the window. */
    const ring = (cx: number, cy: number, r: number) => Array.from({ length: 32 }, (_, i) => [cx + r * Math.cos((i / 32) * Math.PI * 2), cy + r * Math.sin((i / 32) * Math.PI * 2)])

    it("with only a point pick, samples inside the ring: each thing's share, whole when its box is inside, under 2% left out", () => {
        const h = host()
        // A boar in the middle (its box inside the ring), grass round it, and the sky top left, outside the ring.
        h.recorder.pick((x, y) => {
            if (x < 0.1 && y < 0.1) return [{ id: "sky", kind: "sky" }]
            if (Math.abs(x - 0.5) < 0.05 && Math.abs(y - 0.5) < 0.05) return [{ id: "mob:4", kind: "actor", name: "Boar", screen: [0.45, 0.45, 0.1, 0.1] }]
            return [{ id: "grass:c1", kind: "grass", screen: [0, 0, 1, 1] }]
        })
        const hits = h.recorder.underPath(ring(0.5, 0.5, 0.2), "ring")!
        expect(hits.map((x) => [x.id, x.inside])).toEqual([["grass:c1", "part"], ["mob:4", "whole"]])
        expect(hits[0].share + hits[1].share).toBeCloseTo(1, 1)
        expect(hits[1].share).toBeGreaterThan(0.02)
        expect(hits[1].share).toBeLessThan(0.2)
        expect(hits.some((x) => x.id === "sky")).toBe(false)
    })

    it("a line: sampled along it, everything part", () => {
        const h = host()
        h.recorder.pick((x) => [x < 0.5 ? { id: "a", kind: "prop", screen: [0.3, 0.4, 0.05, 0.05] } : { id: "b", kind: "prop" }])
        const hits = h.recorder.underPath([[0.2, 0.5], [0.5, 0.5], [0.8, 0.5]], "line")!
        expect(hits.map((x) => [x.id, x.share, x.inside])).toEqual([["a", 0.5, "part"], ["b", 0.5, "part"]])
    })

    it("a cart's own pickPath answers instead, checked, ranked, under 2% left out, at most 16", () => {
        const h = host()
        h.recorder.pick(() => [{ id: "not asked", kind: "prop" }])
        let got: unknown = null
        h.recorder.pickPath((path, shape) => {
            got = [path.length, shape]
            return [
                { id: "leaf:3", kind: "leaf", share: 0.1, inside: "whole" },
                { id: "tree:8", kind: "prop", share: 0.6, inside: "part", group: { kind: "leaves", count: 40 } },
                { id: "no share", kind: "prop" } as never,
                { id: "odd", kind: "prop", share: 3, inside: "sideways" } as never,
                ...Array.from({ length: 20 }, (_, i) => ({ id: `p:${i}`, kind: "prop", share: 0.01, inside: "part" as const })),
            ]
        })
        const hits = h.recorder.underPath([...ring(0.5, 0.5, 0.1), [Number.NaN, 1]], "ring")!
        expect(got).toEqual([32, "ring"])
        expect(hits.map((x) => [x.id, x.share, x.inside])).toEqual([["odd", 1, "part"], ["tree:8", 0.6, "part"], ["leaf:3", 0.1, "whole"]])
        expect(hits[1].group).toEqual({ kind: "leaves", count: 40 })
        expect(h.recorder.picks()).toBe(true)
        // Twenty real ones: sixteen kept, the largest first, two places.
        h.recorder.pickPath(() => Array.from({ length: 20 }, (_, i) => ({ id: `p:${i}`, kind: "prop", share: 0.03 + i * 0.01 + 0.0012, inside: "part" as const })))
        const many = h.recorder.underPath(ring(0.5, 0.5, 0.1), "ring")!
        expect(many.length).toBe(16)
        expect(many[0]).toEqual({ id: "p:19", kind: "prop", share: 0.22, inside: "part" })
        expect(many[15].id).toBe("p:4")
    })

    it("a ring run past the window's edge: shares are of the part that shows, not of the edge", () => {
        const h = host()
        // A prop along the left edge (x under 0.1), the ground elsewhere; the ring is centred on the edge, half off.
        h.recorder.pick((x) => [x < 0.1 ? { id: "prop:edge", kind: "prop" } : { id: "ground", kind: "ground" }])
        const hits = h.recorder.underPath(ring(0, 0.5, 0.2), "ring")!
        const share = Object.fromEntries(hits.map((x) => [x.id, x.share]))
        expect(share["prop:edge"]).toBeGreaterThan(0.4)
        expect(share["prop:edge"]).toBeLessThan(0.65)
        expect(share["prop:edge"] + share["ground"]).toBeCloseTo(1, 1)
        // Wholly off the window: nothing.
        expect(h.recorder.underPath(ring(-0.5, 0.5, 0.2), "ring")).toBe(null)
    })

    it("null for no pick, a path too short, a shape it does not know, or a pick that throws", () => {
        const h = host()
        expect(h.recorder.underPath(ring(0.5, 0.5, 0.2), "ring")).toBe(null)
        h.recorder.pick(() => [{ id: "a", kind: "prop" }])
        expect(h.recorder.underPath([[0.5, 0.5]], "ring")).toBe(null)
        expect(h.recorder.underPath(ring(0.5, 0.5, 0.2), "blob" as never)).toBe(null)
        h.recorder.pickPath(() => { throw new Error("no id frame yet") })
        expect(h.recorder.underPath(ring(0.5, 0.5, 0.2), "ring")).toBe(null)
    })
})

/** A host for the context half: what the cart attached, and how often its offers changed. */
function contextHost(listening = true) {
    const attached: RecordAttached[] = []
    let changes = 0
    let now = 2000
    let on = listening
    const recorder = createRecord({
        sink: () => null,
        schedule: () => {},
        now: () => now,
        attachSink: () => (on ? (c) => { attached.push(c) } : null),
        offersChanged: () => { changes++ },
    })
    return { recorder, attached, changes: () => changes, tick: (ms: number) => { now += ms }, listen: (v: boolean) => { on = v } }
}

const STROKE: RecordMoment = { kind: "stroke", t: 1500, stroke: 3, shape: "ring", at: [0.42, 0.61] }

describe("record.context: where things stand at a recorder's moments", () => {
    it("answers a moment with the cart's fields, copied as they were when asked", async () => {
        const h = contextHost()
        const p = { x: 12.1, y: 0, z: -40.3 }
        const seen: RecordMoment[] = []
        h.recorder.context((m) => { seen.push(m); return { zone: "Old Crypt, floor 2", pos: [p.x, p.y, p.z], p } })
        const answer = h.recorder.contextAt(STROKE)
        p.x = 99
        expect(await answer).toEqual({ zone: "Old Crypt, floor 2", pos: [12.1, 0, -40.3], p: { x: 12.1, y: 0, z: -40.3 } })
        expect(seen).toEqual([STROKE])
    })

    it("waits for a promise, and answers null for no context, null, a throw, a rejection, an array or too many bytes", async () => {
        const h = contextHost()
        expect(await h.recorder.contextAt(STROKE)).toBe(null)
        h.recorder.context(async () => ({ seed: "dw-7f31" }))
        expect(await h.recorder.contextAt(STROKE)).toEqual({ seed: "dw-7f31" })
        for (const fn of [() => null, () => { throw new Error("no") }, async () => { throw new Error("no") }, () => [1, 2] as unknown as Record<string, unknown>,
            () => ({ big: "x".repeat(4100) })]) {
            h.recorder.context(fn)
            expect(await h.recorder.contextAt(STROKE)).toBe(null)
        }
    })

    it("offers start, stroke and end unless the cart names its own, ticks whole seconds 1 to 600, and says each change", () => {
        const h = contextHost()
        expect(h.recorder.offers()).toBe(null)
        h.recorder.context(() => ({}))
        expect(h.recorder.offers()).toEqual({ on: ["start", "stroke", "end"] })
        h.recorder.context(() => ({}), { on: ["stroke", "stroke", "tick", "", 7 as unknown as string], every: 4.6 })
        expect(h.recorder.offers()).toEqual({ on: ["stroke", "tick"], every: 5 })
        h.recorder.context(() => ({}), { every: 0 })
        expect(h.recorder.offers()!.every).toBe(1)
        h.recorder.context(() => ({}), { every: 9000 })
        expect(h.recorder.offers()!.every).toBe(600)
        h.recorder.context(() => ({}), { on: Array.from({ length: 20 }, (_, i) => "k" + i) })
        expect(h.recorder.offers()!.on.length).toBe(16)
        h.recorder.context(() => ({}), { every: Number.NaN })
        expect(h.recorder.offers()).toEqual({ on: ["start", "stroke", "end"] })
        expect(h.changes()).toBe(6)
    })

    it("lets a later context replace an earlier one, and an old take-back leave the new one alone", async () => {
        const h = contextHost()
        const offFirst = h.recorder.context(() => ({ from: "first" }))
        const offSecond = h.recorder.context(() => ({ from: "second" }), { on: ["end"] })
        offFirst()
        expect(await h.recorder.contextAt(STROKE)).toEqual({ from: "second" })
        expect(h.changes()).toBe(2)
        offSecond()
        expect(h.recorder.offers()).toBe(null)
        expect(await h.recorder.contextAt(STROKE)).toBe(null)
        expect(h.changes()).toBe(3)
    })
})

describe("record.attach: where things stand, on the cart's own account", () => {
    it("sends its fields with the label and the cart's time, copied, and the label cut at 64", () => {
        const h = contextHost()
        const pos = [3, -8, 14]
        h.recorder.attach("entered room", { zone: "Old Crypt, floor 3", pos })
        pos[0] = 0
        h.recorder.attach("x".repeat(80), { level: 7 })
        expect(h.attached).toEqual([
            { t: 2000, why: "entered room", fields: { zone: "Old Crypt, floor 3", pos: [3, -8, 14] } },
            { t: 2000, why: "x".repeat(64), fields: { level: 7 } },
        ])
    })

    it("with no fields asks the context function now, with an attach moment", async () => {
        const h = contextHost()
        const seen: RecordMoment[] = []
        h.recorder.context((m) => { seen.push(m); return { zone: "Old Crypt" } })
        h.tick(250)
        h.recorder.attach("door opened")
        await Promise.resolve()
        await Promise.resolve()
        expect(seen).toEqual([{ kind: "attach", t: 2250, why: "door opened" }])
        expect(h.attached).toEqual([{ t: 2250, why: "door opened", fields: { zone: "Old Crypt" } }])
    })

    it("sends nothing while nobody records, without a label, with no context to ask, or with fields it cannot send", async () => {
        const h = contextHost(false)
        let read = 0
        h.recorder.context(() => { read++; return { a: 1 } })
        h.recorder.attach("door opened")
        h.recorder.attach("door opened", { a: 1 })
        expect(read).toBe(0)
        h.listen(true)
        h.recorder.attach("", { a: 1 })
        h.recorder.attach("too big", { big: "x".repeat(4100) })
        h.recorder.attach("a list", [1, 2] as unknown as Record<string, unknown>)
        h.recorder.context(() => null)
        h.recorder.attach("nothing to say")
        await Promise.resolve()
        await Promise.resolve()
        expect(h.attached).toEqual([])
    })
})

describe("record, as a cart imports it", () => {
    const g = globalThis as { __ojRecord?: unknown, __ojRecordUnder?: (x: number, y: number) => unknown, __ojRecordPicks?: () => boolean,
        __ojRecordUnderPath?: (path: number[][], shape: string) => unknown }
    afterEach(() => { delete g.__ojRecord })

    it("is a silent no-op with no receiver: a cart in Unity after eject, or a page nobody records", async () => {
        expect(g.__ojRecord).toBe(undefined)
        let read = 0
        expect(() => record("hit", { get damage() { read++; return 1 } })).not.toThrow()
        await Promise.resolve()
        expect(read).toBe(0)
    })

    it("is oj's, and reaches the sandbox's receiver as the task ends", async () => {
        expect(oj.record).toBe(record)
        const got: RecordEvent[][] = []
        g.__ojRecord = (events: RecordEvent[]) => { got.push(events) }
        record("mark", { label: "boss pulled" })
        expect(got).toEqual([])
        await Promise.resolve()
        expect(got.length).toBe(1)
        expect(got[0]![0]!.kind).toBe("mark")
        expect(got[0]![0]!.label).toBe("boss pulled")
        expect(typeof got[0]![0]!.t).toBe("number")
    })

    it("says whether a recorder listens, as the receiver comes and goes", () => {
        expect(record.listening()).toBe(false)
        g.__ojRecord = () => {}
        expect(record.listening()).toBe(true)
        delete g.__ojRecord
        expect(record.listening()).toBe(false)
    })

    it("answers the sandbox's pick through a hidden global", () => {
        expect(Object.keys(globalThis)).not.toContain("__ojRecordUnder")
        expect(g.__ojRecordPicks!()).toBe(false)
        const off = record.pick(() => [{ id: "ground", kind: "ground", pos: [1, 0, 2] }])
        expect(g.__ojRecordPicks!()).toBe(true)
        expect(g.__ojRecordUnder!(0.5, 0.5)).toEqual([{ id: "ground", kind: "ground", pos: [1, 0, 2] }])
        expect(Object.keys(globalThis)).not.toContain("__ojRecordUnderPath")
        expect(g.__ojRecordUnderPath!([[0.4, 0.4], [0.6, 0.4], [0.6, 0.6], [0.4, 0.6]], "ring")).toEqual([
            { id: "ground", kind: "ground", pos: [1, 0, 2], share: 1, inside: "part" }])
        off()
        expect(g.__ojRecordUnder!(0.5, 0.5)).toBe(null)
        expect(g.__ojRecordUnderPath!([[0.4, 0.4], [0.6, 0.4], [0.6, 0.6]], "ring")).toBe(null)
    })

    it("tells the sandbox its context's moments, answers its moments, and attaches through hidden globals", async () => {
        const h = globalThis as { __ojRecordOffers?: () => unknown, __ojRecordContext?: (m: RecordMoment) => Promise<unknown>,
            __ojRecordOffersChanged?: () => void, __ojRecordAttach?: (c: RecordAttached) => void }
        expect(Object.keys(globalThis)).not.toContain("__ojRecordOffers")
        expect(Object.keys(globalThis)).not.toContain("__ojRecordContext")
        let told = 0
        h.__ojRecordOffersChanged = () => { told++ }
        const off = record.context(() => ({ zone: "Old Crypt" }), { every: 5 })
        expect(told).toBe(1)
        expect(h.__ojRecordOffers!()).toEqual({ on: ["start", "stroke", "end"], every: 5 })
        expect(await h.__ojRecordContext!(STROKE)).toEqual({ zone: "Old Crypt" })
        const got: RecordAttached[] = []
        record.attach("level up", { level: 7 })
        h.__ojRecordAttach = (c) => { got.push(c) }
        record.attach("level up", { level: 7 })
        expect(got.map((c) => [c.why, c.fields])).toEqual([["level up", { level: 7 }]])
        off()
        expect(told).toBe(2)
        expect(h.__ojRecordOffers!()).toBe(null)
        delete h.__ojRecordOffersChanged
        delete h.__ojRecordAttach
    })
})
