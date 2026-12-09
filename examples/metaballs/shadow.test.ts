import { describe, it, expect } from "vitest"
import { createShadow, cast, shade } from "./shadow"
import type { Ball } from "./surface"

const ball = (y: number, x = 0): Ball => ({ x, y, z: 0, r: 0.5, color: [1, 1, 1] })

describe("shade", () => {
    it("is darkest under a ball, and nothing far from it", () => {
        // A ball resting on the floor: its whole darkness, under its centre.
        expect(shade([ball(-1.5)], 0, 0, -2, 0.8, 0.7)).toBeCloseTo(0.7, 6)
        expect(shade([ball(-1.5)], 3, 0, -2, 0.8, 0.7)).toBeLessThan(1e-6)
    })

    it("spreads and pales as the ball rises, holding the same dark in all", () => {
        const low = [ball(-1.5)], high = [ball(0.5)]
        expect(shade(high, 0, 0, -2, 0.8, 0.7)).toBeLessThan(shade(low, 0, 0, -2, 0.8, 0.7) / 3)
        expect(shade(high, 1.2, 0, -2, 0.8, 0.7)).toBeGreaterThan(shade(low, 1.2, 0, -2, 0.8, 0.7))
        const total = (balls: Ball[]) => { let s = 0; for (let x = -8; x <= 8; x += 0.02) for (let z = -8; z <= 8; z += 0.02) s += shade(balls, x, z, -2, 0.8, 0.1); return s }
        expect(total(high) / total(low)).toBeCloseTo(1, 1)
    })

    it("darkens where two overlap, never past black", () => {
        const one = shade([ball(-1.5)], 0, 0, -2, 0.8, 0.7)
        const two = shade([ball(-1.5), ball(-1.5)], 0, 0, -2, 0.8, 0.7)
        expect(two).toBeGreaterThan(one)
        expect(shade(Array.from({ length: 16 }, () => ball(-1.5)), 0, 0, -2, 0.8, 0.9)).toBeLessThanOrEqual(1)
    })
})

describe("cast", () => {
    it("writes each vertex's darkness into its alpha, as linear light needs it", () => {
        const s = createShadow(4, 8, -2)
        cast(s, [ball(-1.5, 1)], -2, 0.8, 0.7)
        for (let v = 0; v < s.positions.length / 3; v++) {
            const dark = shade([ball(-1.5, 1)], s.positions[v * 3], s.positions[v * 3 + 2], -2, 0.8, 0.7)
            // Over a floor of linear brightness L, the result's sRGB is (1 - dark) of the floor's.
            const L = 0.2, kept = L * (1 - s.colors[v * 4 + 3])
            expect(Math.pow(kept, 1 / 2.2)).toBeCloseTo(Math.pow(L, 1 / 2.2) * (1 - dark), 6)
            expect(s.positions[v * 3 + 1]).toBe(-2)
        }
        expect(s.indices.length).toBe(8 * 8 * 6)
    })
})
