import { describe, it, expect, afterEach } from "vitest"
import { createRecord, record, type RecordEvent } from "../record"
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

describe("record, as a cart imports it", () => {
    const g = globalThis as { __ojRecord?: unknown, __ojRecordUnder?: (x: number, y: number) => unknown, __ojRecordPicks?: () => boolean }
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
        expect(record.on()).toBe(false)
        g.__ojRecord = () => {}
        expect(record.on()).toBe(true)
        delete g.__ojRecord
        expect(record.on()).toBe(false)
    })

    it("answers the sandbox's pick through a hidden global", () => {
        expect(Object.keys(globalThis)).not.toContain("__ojRecordUnder")
        expect(g.__ojRecordPicks!()).toBe(false)
        const off = record.pick(() => [{ id: "ground", kind: "ground", pos: [1, 0, 2] }])
        expect(g.__ojRecordPicks!()).toBe(true)
        expect(g.__ojRecordUnder!(0.5, 0.5)).toEqual([{ id: "ground", kind: "ground", pos: [1, 0, 2] }])
        off()
        expect(g.__ojRecordUnder!(0.5, 0.5)).toBe(null)
    })
})
