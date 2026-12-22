import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fakeCS, HOSTS } from "./fake-cs"

let savedCS: unknown

async function load(cs: unknown) {
    vi.resetModules()
    ;(globalThis as any).CS = cs
    return (await import("../memory")).memoryCounts
}

beforeEach(() => { savedCS = (globalThis as any).CS })
afterEach(() => { (globalThis as any).CS = savedCS; vi.restoreAllMocks() })

describe("memoryCounts", () => {
    it("reads the host's report, with ten entries a kind unless told", async () => {
        const CountJson = vi.fn((_n: number) => JSON.stringify({ meshes: { count: 3, heapBytes: 0, gpuBytes: 96, largest: [] } }))
        const memoryCounts = await load(fakeCS({ "OneJS.LiveObjects": { CountJson } }))
        expect(memoryCounts()!.meshes).toEqual({ count: 3, heapBytes: 0, gpuBytes: 96, largest: [] })
        memoryCounts(0)
        expect(CountJson.mock.calls).toEqual([[10], [0]])
        expect(() => memoryCounts(-1)).toThrow("[oj] memoryCounts takes how many entries to name")
        expect(() => memoryCounts(1.5)).toThrow("a whole number from 0 up, and got 1.5")
    })

    it("is null on a OneJS that does not count, and says so once", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
        for (const older of HOSTS.map((host) => fakeCS({ "OneJS.Network": {} }, { host }))) {
            warn.mockClear()
            const memoryCounts = await load(older)
            expect(memoryCounts()).toBeNull()
            expect(memoryCounts()).toBeNull()
            expect(warn).toHaveBeenCalledTimes(1)
        }
    })

    it("does not take the host's own failure for an older host", async () => {
        const memoryCounts = await load(fakeCS({ "OneJS.LiveObjects": { CountJson: () => { throw new Error("no memory left") } } }))
        expect(() => memoryCounts()).toThrow("no memory left")
    })
})
