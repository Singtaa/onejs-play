import { describe, expect, it } from "vitest"
import { sweepPart } from "./sweep-part"

describe("a machine's part of the sweep", () => {
    const carts = Array.from({ length: 55 }, (_, i) => `cart-${i}`)

    it("is every cart when no part is named", () => {
        expect(sweepPart(carts, undefined)).toEqual(carts)
        expect(sweepPart(carts, "")).toEqual(carts)
    })

    it("leaves no cart out and runs none twice, over all the parts", () => {
        for (const n of [1, 2, 3]) {
            const parts = Array.from({ length: n }, (_, k) => sweepPart(carts, `${k + 1}/${n}`))
            expect(parts.flat().sort()).toEqual([...carts].sort())
        }
    })

    it.each(["0/2", "3/2", "2", "1/0", "half", "1/2/3"])("refuses %s, which would sweep nothing or the wrong carts", (part) => {
        expect(() => sweepPart(carts, part)).toThrow("OJ_SWEEP_PART")
    })
})
