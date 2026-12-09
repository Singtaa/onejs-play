import { describe, it, expect } from "vitest"
import { createSurface, polygonize, type Ball } from "./surface"
import { createMirror, reflect } from "./reflection"

const BALLS: Ball[] = [{ x: 0, y: 0.5, z: 0, r: 0.8, color: [1, 0, 0] }]

/** A triangle's face normal from its corners in index order, with the surface's own winding rule (u x w). */
function face(P: Float32Array, a: number, b: number, c: number): [number, number, number] {
    const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2]
    const wx = P[c * 3] - P[a * 3], wy = P[c * 3 + 1] - P[a * 3 + 1], wz = P[c * 3 + 2] - P[a * 3 + 2]
    return [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx]
}

describe("reflection", () => {
    const s = createSurface()
    polygonize(s, BALLS, 24, 4, 1, false)
    const m = createMirror()
    reflect(s, -2, 1.5, m)

    it("flips every vertex and normal through the floor", () => {
        expect(s.vertices).toBeGreaterThan(300)
        for (let v = 0; v < s.vertices; v += 37) {
            expect(m.positions[v * 3]).toBe(s.positions[v * 3])
            expect(m.positions[v * 3 + 1]).toBeCloseTo(-4 - s.positions[v * 3 + 1], 5)
            expect(m.normals[v * 3 + 1]).toBe(-s.normals[v * 3 + 1])
        }
    })

    it("fades each vertex to e^-(h / falloff)^2 at h metres above the floor, its colour kept", () => {
        for (let v = 0; v < s.vertices; v += 37) {
            const height = s.positions[v * 3 + 1] + 2
            expect(m.colors[v * 4]).toBe(s.colors[v * 3])
            expect(m.colors[v * 4 + 3]).toBeCloseTo(Math.exp(-((height / 1.5) ** 2)), 6)
        }
    })

    /** The share of faces whose winding agrees with their normals. */
    const agreeing = (P: Float32Array, N: Float32Array, I: Uint32Array) => {
        let agree = 0, triangles = 0
        for (let t = 0; t < s.vertices; t += 3) {
            const f = face(P, I[t], I[t + 1], I[t + 2])
            if (Math.hypot(...f) < 1e-9) continue
            triangles++
            if (f[0] * N[t * 3] + f[1] * N[t * 3 + 1] + f[2] * N[t * 3 + 2] > 0) agree++
        }
        expect(triangles).toBeGreaterThan(100)
        return agree / triangles
    }

    it("keeps every face's front on the side its normals point to", () => {
        // The surface itself passes the same rule, so the rule's sign is right.
        expect(agreeing(s.positions, s.normals, s.indices)).toBeGreaterThan(0.99)
        expect(agreeing(m.positions, m.normals, m.indices)).toBeGreaterThan(0.99)
        // And the mirror without its swap fails it.
        expect(agreeing(m.positions, m.normals, s.indices)).toBeLessThan(0.01)
    })
})
