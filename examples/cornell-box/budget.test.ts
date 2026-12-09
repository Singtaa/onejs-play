import { describe, it, expect } from "vitest"
import { LADDER, createBudget, stepBudget, topRung } from "./budget"

/** Feeds `seconds` of frames `dt` long; answers each change. */
function run(b: ReturnType<typeof createBudget>, dt: number, seconds: number, top: number): number[] {
    const changes: number[] = []
    for (let t = 0; t < seconds; t += dt) {
        const next = stepBudget(b, dt, top)
        if (next !== null) changes.push(next)
    }
    return changes
}

describe("the work budget", () => {
    it("climbs while frames keep up, to the screen's own pixels and no further", () => {
        const b = createBudget()
        run(b, 1 / 60, 30, topRung(2))
        expect(LADDER[b.rung]).toEqual({ scale: 2, spp: 4 })
        const one = createBudget()
        run(one, 1 / 60, 30, topRung(1))
        expect(LADDER[one.rung].scale).toBe(1)
    })

    it("steps down on slow frames, holds below the rung that was slow, and tries it again later", () => {
        const b = createBudget(5)
        run(b, 1 / 30, 2, topRung(3))
        expect(b.rung).toBe(4)
        expect(b.ceiling).toBe(4)
        run(b, 1 / 60, 5, topRung(3))
        expect(b.rung).toBe(4)
        run(b, 1 / 60, 10, topRung(3))
        expect(b.rung).toBe(5)
    })

    it("does nothing while warming up", () => {
        const b = createBudget(3, 1)
        expect(run(b, 1 / 10, 0.9, topRung(2))).toEqual([])
    })

    it("starts at the cheapest rung", () => {
        expect(createBudget().rung).toBe(0)
    })
})
