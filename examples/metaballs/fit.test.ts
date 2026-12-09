import { describe, it, expect } from "vitest"
import { fitDistance, ease, type View } from "./fit"

const RAD = Math.PI / 180
const FRONT: View = { yaw: 0, pitch: 0, fov: 60, aspect: 1, fill: [1, 1] }

/** Where the orbit puts its eye, as useOrbit's orbitEye does. */
function eye(target: readonly number[], yaw: number, pitch: number, d: number) {
    const flat = Math.cos(pitch * RAD) * d
    return [target[0] - Math.sin(yaw * RAD) * flat, target[1] + Math.sin(pitch * RAD) * d, target[2] - Math.cos(yaw * RAD) * flat]
}

/** How far off the picture's centre a point is, as a share of the half field, across and up, seen from `at` looking at `target`. */
function onScreen(p: number[], at: number[], target: number[], fov: number, aspect: number) {
    const f = target.map((t, i) => t - at[i]); const fl = Math.hypot(...f); const F = f.map((v) => v / fl)
    const R = [F[2], 0, -F[0]]; const rl = Math.hypot(...R); const Rn = R.map((v) => v / rl)
    const U = [F[1] * Rn[2] - F[2] * Rn[1], F[2] * Rn[0] - F[0] * Rn[2], F[0] * Rn[1] - F[1] * Rn[0]]
    const v = p.map((c, i) => c - at[i]); const z = v[0] * F[0] + v[1] * F[1] + v[2] * F[2]
    const t = Math.tan(fov * RAD / 2)
    return [Math.abs(v[0] * Rn[0] + v[2] * Rn[2]) / (z * t * aspect), Math.abs(v[0] * U[0] + v[1] * U[1] + v[2] * U[2]) / (z * t)]
}

describe("fitDistance", () => {
    it("frames a point straight up from the target at its height over tan(half the field)", () => {
        const d = fitDistance([0, 1, 0], 1, 1, [0, 0, 0], FRONT, 0)
        expect(d).toBeCloseTo(1 / Math.tan(30 * RAD))
    })

    it("puts the farthest point at the picture's edge from any yaw and pitch, and none outside", () => {
        const points: number[] = []
        for (let i = 0; i < 40; i++) points.push(Math.sin(i * 1.7) * 2, Math.cos(i * 2.3) * 1.2, Math.sin(i * 0.9 + 1) * 1.6)
        const target = [0, -0.3, 0]
        for (const [yaw, pitch, aspect] of [[25, 26, 16 / 9], [-120, 38, 390 / 844], [200, 10, 1]]) {
            const view: View = { yaw, pitch, fov: 50, aspect, fill: [0.8, 0.9] }
            const d = fitDistance(points, 40, 1, target as [number, number, number], view, 0)
            const at = eye(target, yaw, pitch, d)
            let edge = 0
            for (let i = 0; i < 40; i++) {
                const [x, y] = onScreen(points.slice(i * 3, i * 3 + 3), at, target, 50, aspect)
                expect(x).toBeLessThanOrEqual(0.8 + 1e-9)
                expect(y).toBeLessThanOrEqual(0.9 + 1e-9)
                edge = Math.max(edge, x / 0.8, y / 0.9)
            }
            expect(edge).toBeCloseTo(1, 6)
        }
    })

    it("passes over points lower than it is told to frame", () => {
        expect(fitDistance([0, 1, 0, 0, -5, 0], 2, 1, [0, 0, 0], FRONT, 0, -2)).toBeCloseTo(1 / Math.tan(30 * RAD))
        expect(fitDistance([0, 1, 0, 0, -5, 0], 2, 1, [0, 0, 0], FRONT, 0)).toBeCloseTo(5 / Math.tan(30 * RAD))
    })

    it("never comes closer than it is told", () => {
        expect(fitDistance([0, 0.01, 0], 1, 1, [0, 0, 0], FRONT, 4)).toBe(4)
    })
})

describe("ease", () => {
    it("closes the gap by the same share each second, however the second is cut", () => {
        let v = 0
        for (let i = 0; i < 60; i++) v = ease(v, 10, 2, 1 / 60)
        expect(v).toBeCloseTo(ease(0, 10, 2, 1), 9)
        expect(v).toBeCloseTo(10 * (1 - Math.exp(-2)), 9)
    })
})
