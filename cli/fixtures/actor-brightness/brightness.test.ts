import { describe, expect, it } from "vitest"
import { check } from "./brightness.playtest.mjs"

const model = (level: number, gain: number) => ({
    pixels: 60000, mean: level * Math.sqrt(gain),
    linearMean: level / 255 * gain, linearContrast: 0.03 * gain,
})
const readings = [1, 1.3, 1.6].map((gain) => ({
    gain, models: { dark: model(40, gain), light: model(80, gain) },
}))

describe("actor brightness render proof", () => {
    it("passes a linear gain on both models and their contrast", () => {
        expect(() => check(readings)).not.toThrow()
    })

    it("fails when both models draw unchanged", () => {
        const unchanged = readings.map(({ gain }) => ({ gain, models: readings[0]!.models }))
        expect(() => check(unchanged)).toThrow(/linearMean ratio 1\.000/)
    })

    it("fails an additive wash that raises the mean and leaves contrast unchanged", () => {
        const washed = structuredClone(readings)
        washed[2]!.models.dark.linearContrast = 0.03
        expect(() => check(washed)).toThrow(/linearContrast ratio 1\.000/)
    })
})
