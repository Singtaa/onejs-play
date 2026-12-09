import { describe, it, expect } from "vitest"
import { centred, velocity, FASTEST } from "./finger"

describe("finger", () => {
    it("puts the middle at 0 and the top edge at half a height", () => {
        expect(centred(640, 360, 1280, 720)).toEqual([0, 0])
        expect(centred(640, 0, 1280, 720)).toEqual([0, 0.5])
        const [x, y] = centred(1280, 720, 1280, 720)
        expect(x).toBeCloseTo(640 / 720)
        expect(y).toBe(-0.5)
    })

    it("measures by the shorter side on a phone held upright", () => {
        expect(centred(390, 422, 390, 844)).toEqual([0.5, 0])
        const [, y] = centred(195, 0, 390, 844)
        expect(y).toBeCloseTo(422 / 390)
    })

    it("reads speed in units a second, capped both ways", () => {
        const [vx, vy] = velocity([0, 0], 1, [0.1, -0.05], 1.1)
        expect(vx).toBeCloseTo(1)
        expect(vy).toBeCloseTo(-0.5)
        expect(velocity([0, 0], 1, [5, -5], 1.5)).toEqual([FASTEST, -FASTEST])
    })

    it("counts two reads in one frame a frame apart", () => {
        const [vx] = velocity([0, 0], 2, [0.01, 0], 2)
        expect(vx).toBeCloseTo(0.6)
    })
})
