import { describe, it, expect } from "vitest"
import { box, ball } from "./shapes"
import { layWall, swing, period, Recording, POSE } from "./wall"

/** How many of a shape's triangles face away from its centre, wound as Unity draws a front. */
function outward(s: { positions: number[], indices: number[] }): number {
    const P = s.positions
    let n = 0
    for (let t = 0; t < s.indices.length; t += 3) {
        const [a, b, c] = [s.indices[t]! * 3, s.indices[t + 1]! * 3, s.indices[t + 2]! * 3]
        const ux = P[b]! - P[a]!, uy = P[b + 1]! - P[a + 1]!, uz = P[b + 2]! - P[a + 2]!
        const wx = P[c]! - P[a]!, wy = P[c + 1]! - P[a + 1]!, wz = P[c + 2]! - P[a + 2]!
        const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx
        const cx = (P[a]! + P[b]! + P[c]!) / 3, cy = (P[a + 1]! + P[b + 1]! + P[c + 1]!) / 3, cz = (P[a + 2]! + P[b + 2]! + P[c + 2]!) / 3
        const area = Math.hypot(nx, ny, nz)
        if (area < 1e-9) { n++; continue }
        if (nx * cx + ny * cy + nz * cz > 0) n++
    }
    return n
}

describe("shapes", () => {
    it("winds every face of a box outward, and sizes it as asked", () => {
        const b = box(0.6, 0.3, 0.2)
        expect(outward(b)).toBe(b.indices.length / 3)
        const xs = b.positions.filter((_, i) => i % 3 === 0)
        expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(0.6)
    })

    it("winds every face of a ball outward", () => {
        const s = ball(0.7, 12)
        expect(outward(s)).toBe(s.indices.length / 3)
    })
})

describe("the wall", () => {
    it("lays rows of equal length, shifted half a brick every other row", () => {
        const bricks = layWall(10, 4, 0.6, 0.3)
        expect(bricks.length).toBe(10 + 11 + 10 + 11)
        const row = (r: number) => bricks.filter((b) => Math.abs(b.at[1] - 0.3 * (r + 0.5)) < 1e-6)
        for (let r = 0; r < 4; r++) {
            const total = row(r).reduce((s, b) => s + b.width, 0)
            expect(total).toBeCloseTo(6)
        }
        // No joint in a row lines up with one in the row below.
        const joints = (r: number) => row(r).slice(1).map((b) => b.at[0] - b.width / 2)
        for (const j of joints(1)) for (const k of joints(0)) expect(Math.abs(j - k)).toBeGreaterThan(0.2)
    })

    it("swings from behind the wall, through its plane, to the camera's side and back in one period", () => {
        const pivot: [number, number, number] = [0, 7, 0]
        const start = swing(pivot, 6, 50, 9.81, 0)
        expect(start[2]).toBeGreaterThan(4)
        const quarter = swing(pivot, 6, 50, 9.81, period(6, 9.81) / 4)
        expect(quarter[2]).toBeCloseTo(0)
        expect(quarter[1]).toBeCloseTo(1)
        const half = swing(pivot, 6, 50, 9.81, period(6, 9.81) / 2)
        expect(half[2]).toBeCloseTo(-start[2])
        const whole = swing(pivot, 6, 50, 9.81, period(6, 9.81))
        expect(whole[2]).toBeCloseTo(start[2])
    })

    it("swings in a plane turned by its yaw, the same distance out", () => {
        const pivot: [number, number, number] = [0, 7, 0]
        const straight = swing(pivot, 6, 50, 9.81, 0)
        const slant = swing(pivot, 6, 50, 9.81, 0, 40)
        expect(slant[1]).toBeCloseTo(straight[1])
        expect(Math.hypot(slant[0], slant[2])).toBeCloseTo(straight[2])
        expect(slant[0]).toBeCloseTo(straight[2] * Math.sin(40 * Math.PI / 180))
    })

    it("swings slower under weaker gravity", () => {
        expect(period(6, 2)).toBeGreaterThan(period(6, 9.81) * 2)
    })

    it("plays a recording back from its last frame to its first, and holds there", () => {
        const rec = new Recording(2)
        for (let f = 0; f < 5; f++) rec.add((i, out, at) => { out[at] = f * 10 + i }, f / 10)
        expect(rec.at(0)![0]).toBe(40)
        expect(rec.at(2.5)![POSE]).toBe(21)
        expect(rec.at(99)![0]).toBe(0)
        expect(rec.timeAt(2.5)).toBeCloseTo(0.2)
        rec.clear()
        expect(rec.length).toBe(0)
        expect(rec.at(0)).toBeNull()
    })
})
