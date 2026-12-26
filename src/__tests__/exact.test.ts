import { describe, expect, it } from "vitest"
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { exact } from "../exact"

/** Numbers from -1 to 1 that are the same in every run. */
function spread(count: number): number[] {
    const out: number[] = []
    let s = 12345
    for (let i = 0; i < count; i++) { s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff; out.push(s / 0x40000000 - 1) }
    return out
}

/** How many doubles lie between two of them. */
function apart(a: number, b: number): number {
    if (Object.is(a, b)) return 0
    const bits = new BigInt64Array(new Float64Array([a, b]).buffer)
    return (a < 0) !== (b < 0) ? Infinity : Math.abs(Number(bits[0] - bits[1]))
}

const AROUND: Array<[keyof typeof exact, (n: number) => number]> = [
    ["sin", (n) => n * 1000], ["cos", (n) => n * 1000], ["tan", (n) => n * 1.5], ["atan", (n) => n * 5], ["atan", (n) => n * 1e6],
    ["asin", (n) => n], ["acos", (n) => n], ["exp", (n) => n * 700], ["log", (n) => (n + 1) * 1e6], ["log", (n) => (n + 1) * 1e-300],
]

describe("exact", () => {
    it.each(AROUND)("%s is within a few of the last digit of the engine's own", (name, from) => {
        for (const n of spread(20000)) {
            const x = from(n), mine = (exact[name] as (x: number) => number)(x), its = (Math[name] as (x: number) => number)(x)
            if (apart(mine, its) > 4) expect(mine, `${name}(${x})`).toBe(its)
        }
    })

    it("finds the angle of any direction, on the axes too", () => {
        for (const n of spread(5000)) expect(apart(exact.atan2(n, 1 - n * n - 0.4), Math.atan2(n, 1 - n * n - 0.4))).toBeLessThanOrEqual(4)
        for (const y of [0, -0, 1, -1, Infinity, -Infinity, NaN]) for (const x of [0, -0, 1, -1, Infinity, -Infinity, NaN]) {
            const its = Math.atan2(y, x)
            if (its !== its) expect(exact.atan2(y, x)).toBeNaN()
            else expect(exact.atan2(y, x), `atan2(${y}, ${x})`).toBeCloseTo(its, 14)
        }
    })

    it("raises to a power", () => {
        for (const n of spread(5000)) expect(exact.pow((n + 1) * 50, n * 10) / Math.pow((n + 1) * 50, n * 10)).toBeCloseTo(1, 12)
        expect([exact.pow(3, 5), exact.pow(-2, 3), exact.pow(2, -2), exact.pow(9, 0.5), exact.pow(5, 0)]).toEqual([243, -8, 0.25, 3, 1])
        expect(exact.pow(-2, 0.5)).toBeNaN()
    })

    it("says what the engine says at the ends", () => {
        for (const name of ["sin", "cos", "tan", "asin", "acos", "atan", "exp", "log"] as const) {
            for (const x of [0, 1, -1, 2, Infinity, -Infinity, NaN, 1000, -1000]) {
                const its = Math[name](x)
                if (its !== its) expect(exact[name](x), `${name}(${x})`).toBeNaN()
                else if (!Number.isFinite(its)) expect(exact[name](x), `${name}(${x})`).toBe(its)
                else expect(apart(exact[name](x), its) <= 4 || Math.abs(exact[name](x) - its) < 1e-15, `${name}(${x})`).toBe(true)
            }
        }
        expect(exact.hypot(3, 4, 12)).toBe(13)
    })

    // The promise itself. A change that moves one bit of one result breaks every replay a cart has kept.
    it("gives these very bits, now and always", () => {
        const all: number[] = []
        for (const n of spread(4000)) for (const [name, from] of AROUND) all.push((exact[name] as (x: number) => number)(from(n)))
        for (const n of spread(4000)) all.push(exact.pow((n + 1) * 50, n * 10), exact.atan2(n, 0.3 - n * n))
        expect(createHash("sha256").update(new Uint8Array(new Float64Array(all).buffer)).digest("hex")).toBe("5d11a15799604eec3c6effdb298ebaecd29a76ebbbfc229af0b80f24bfcaee08")
    })

    it("asks the engine for nothing it may round its own way", () => {
        const code = fs.readFileSync(path.join(import.meta.dirname, "..", "exact.ts"), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "")
        const asked = [...code.matchAll(/Math\.(\w+)/g)].map((m) => m[1])
        expect([...new Set(asked)].sort()).toEqual(["PI", "SQRT1_2", "SQRT2", "abs", "round", "sqrt"])
        expect(code).not.toContain("**")
    })
})
