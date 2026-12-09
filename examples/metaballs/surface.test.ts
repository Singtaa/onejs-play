import { describe, it, expect } from "vitest"
import { createSurface, polygonize, fieldAt, chroma, type Ball } from "./surface"
import { TRIANGLES } from "./table"

const ONE: Ball[] = [{ x: 0, y: 0, z: 0, r: 1, color: [1, 0.5, 0] }]

describe("the case table", () => {
    it("has 256 cases, the empty ones at both ends, and whole triangles in each", () => {
        expect(TRIANGLES).toHaveLength(256)
        expect(TRIANGLES[0]).toBe("")
        expect(TRIANGLES[255]).toBe("")
        for (const row of TRIANGLES) expect(row.length % 3).toBe(0)
    })

    it("cuts a case and its complement along the same edges", () => {
        for (let c = 1; c < 255; c++) {
            const edges = (row: string) => [...new Set(row)].sort().join("")
            expect(edges(TRIANGLES[c]), `case ${c}`).toBe(edges(TRIANGLES[255 - c]))
        }
    })
})

describe("polygonize", () => {
    it("meshes one ball as a sphere of its radius, at iso 1", () => {
        const s = createSurface()
        const triangles = polygonize(s, ONE, 24, 3, 1, false)
        expect(triangles).toBeGreaterThan(500)
        const step = 3 / 24
        for (let v = 0; v < s.vertices; v++) {
            const r = Math.hypot(s.positions[v * 3], s.positions[v * 3 + 1], s.positions[v * 3 + 2])
            expect(Math.abs(r - 1)).toBeLessThan(step / 2)
        }
    })

    it("faces every triangle outward, wound clockwise as Unity draws the front", () => {
        const s = createSurface()
        const triangles = polygonize(s, ONE, 16, 3, 1, false)
        const P = s.positions
        let outward = 0
        for (let t = 0; t < triangles; t++) {
            const o = t * 9
            const ux = P[o + 3] - P[o], uy = P[o + 4] - P[o + 1], uz = P[o + 5] - P[o + 2]
            const wx = P[o + 6] - P[o], wy = P[o + 7] - P[o + 1], wz = P[o + 8] - P[o + 2]
            const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx
            if (nx * P[o] + ny * P[o + 1] + nz * P[o + 2] > 0) outward++
        }
        expect(outward).toBe(triangles)
    })

    it("points smooth normals out of the surface, and facets along their face", () => {
        for (const facets of [false, true]) {
            const s = createSurface()
            polygonize(s, ONE, 16, 3, 1, facets)
            for (let v = 0; v < s.vertices; v++) {
                const o = v * 3
                const dot = s.normals[o] * s.positions[o] + s.normals[o + 1] * s.positions[o + 1] + s.normals[o + 2] * s.positions[o + 2]
                expect(dot, `vertex ${v}, facets ${facets}`).toBeGreaterThan(0.8)
            }
        }
    })

    it("joins two close balls into one surface and keeps far ones apart", () => {
        const near: Ball[] = [{ ...ONE[0], x: -0.6 }, { ...ONE[0], x: 0.6 }]
        expect(fieldAt(near, 0, 0, 0)).toBeGreaterThan(1)
        const far: Ball[] = [{ ...ONE[0], r: 0.4, x: -1.2 }, { ...ONE[0], r: 0.4, x: 1.2 }]
        expect(fieldAt(far, 0, 0, 0)).toBeLessThan(1)
    })

    it("colours a vertex by the ball nearest it", () => {
        const two: Ball[] = [{ x: -1, y: 0, z: 0, r: 0.5, color: [1, 0, 0] }, { x: 1, y: 0, z: 0, r: 0.5, color: [0, 0, 1] }]
        const s = createSurface()
        polygonize(s, two, 24, 4, 1, false)
        for (let v = 0; v < s.vertices; v++) {
            const left = s.positions[v * 3] < 0
            expect(s.colors[v * 3] > s.colors[v * 3 + 2]).toBe(left)
        }
    })

    it("keeps the join between gold and violet as vivid as they are, where a plain average is tan", () => {
        const gold: [number, number, number] = [1, 0.85, 0.29], violet: [number, number, number] = [0.48, 0.33, 1]
        const pair: Ball[] = [{ x: -0.55, y: 0, z: 0, r: 0.6, color: gold }, { x: 0.55, y: 0, z: 0, r: 0.6, color: violet }]
        const s = createSurface()
        polygonize(s, pair, 32, 4, 1, false)
        // The vertices round the waist, where the two weigh about the same.
        let waist = 0, dull = 0
        for (let v = 0; v < s.vertices; v++) {
            if (Math.abs(s.positions[v * 3]) > 0.06) continue
            waist++
            if (chroma(s.colors[v * 3], s.colors[v * 3 + 1], s.colors[v * 3 + 2]) < 0.5) dull++
        }
        expect(waist).toBeGreaterThan(20)
        expect(dull).toBe(0)
        // What the plain average would have been there.
        const mean = gold.map((c, i) => (c + violet[i]) / 2)
        expect(chroma(mean[0], mean[1], mean[2])).toBeLessThan(0.3)
    })
})
