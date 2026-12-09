import { describe, it, expect } from "vitest"
import { emit, state, createDiscs, fill, facing, SIDES, type Puff } from "./dust"

const hit = () => {
    const puffs: Puff[] = []
    emit(puffs, 100, [0, 1.5, 0], [0, 0, -1], 7, 1, 6, 4, 3)
    return puffs
}

describe("dust", () => {
    it("throws the same puffs for the same seed, and stops at the cap", () => {
        expect(hit()).toEqual(hit())
        const few: Puff[] = []
        emit(few, 4, [0, 1, 0], [0, 0, -1], 7, 0, 6, 4, 3)
        expect(few.length).toBe(4)
    })

    it("shows nothing before a puff is thrown or after it is gone", () => {
        for (const p of hit()) {
            expect(state(p, p.born - 0.01)).toBeNull()
            expect(state(p, p.born + p.life + 0.01)).toBeNull()
            expect(state(p, p.born + p.life / 2)).not.toBeNull()
        }
    })

    it("lands chips on the ground and keeps them there", () => {
        for (const p of hit().filter((q) => q.chip)) {
            const late = state(p, p.born + p.life * 0.9)!
            const later = state(p, p.born + p.life * 0.95)!
            expect(late.at[1]).toBeCloseTo(0.03)
            expect(later.at).toEqual(late.at)
        }
    })

    it("spreads dust and thins it as it ages", () => {
        const p = hit().find((q) => !q.chip)!
        const young = state(p, p.born + 0.2)!, old = state(p, p.born + p.life * 0.8)!
        expect(old.radius).toBeGreaterThan(young.radius)
        expect(old.alpha).toBeLessThan(young.alpha)
    })

    it("draws a live puff as a disc round its centre and collapses the slots left over", () => {
        const discs = createDiscs(20)
        const { right, up } = facing([0, 2, -10], [0, 2, 0])
        expect(right[0]).toBeCloseTo(1)
        expect(Math.abs(right[2])).toBeCloseTo(0)
        expect(up[1]).toBeCloseTo(1)
        const puffs = hit()
        const shown = fill(discs, puffs, 1.3, right, up)
        expect(shown).toBe(puffs.length)
        const s = state(puffs[0]!, 1.3)!
        expect(discs.positions[0]).toBeCloseTo(s.at[0])
        expect(Math.hypot(discs.positions[3] - s.at[0], discs.positions[4] - s.at[1], discs.positions[5] - s.at[2])).toBeCloseTo(s.radius)
        const unused = shown * (SIDES + 1)
        expect(discs.colors[unused * 4 + 3]).toBe(0)
    })
})
