import { describe, it, expect } from "vitest"
import { MAX_PATHS, SCALES, createBudget, stepBudget } from "./budget"

/** Feeds `seconds` of frames `dt` long. */
function run(b: ReturnType<typeof createBudget>, dt: number, seconds: number) {
    for (let t = 0; t < seconds; t += dt) stepBudget(b, dt)
}

describe("the work budget", () => {
    it("starts at a pixel a point and one path", () => {
        const b = createBudget()
        expect(SCALES[b.scale]).toBe(1)
        expect(b.paths).toBe(1)
    })

    it("adds paths while frames keep up, never touching the pixel count", () => {
        const b = createBudget()
        run(b, 1 / 60, 10)
        expect(b.paths).toBe(MAX_PATHS)
        expect(b.scale).toBe(0)
    })

    it("sheds paths before pixels, and holds below the count that was slow until it has kept up a while", () => {
        const b = createBudget()
        run(b, 1 / 60, 2)
        expect(b.paths).toBeGreaterThan(3)
        const was = b.paths
        run(b, 1 / 30, 0.7)
        const held = b.paths
        expect(held).toBeLessThan(was)
        expect(b.ceiling).toBe(held)
        expect(b.scale).toBe(0)
        run(b, 1 / 60, 3)
        expect(b.paths).toBe(held)
        run(b, 1 / 60, 4)
        expect(b.paths).toBe(held + 1)
    })

    it("drops pixels only when one path a frame is too slow, down to the floor", () => {
        const b = createBudget()
        run(b, 1 / 5, 30)
        expect(b.paths).toBe(1)
        expect(b.scale).toBe(SCALES.length - 1)
    })

    it("does nothing while warming up", () => {
        const b = createBudget(1)
        run(b, 1 / 10, 0.9)
        expect(b.paths).toBe(1)
        expect(b.scale).toBe(0)
    })
})
