import { describe, it, expect } from "vitest"
import check from "./timer-drain.playtest.mjs"

type Numbers = { awaitBeside: number[], chainBeside: number[], sliced: { longest: number, jobsInOneFrame: number } }

/** A game whose cart printed `cart`, and whose page's own timers measure `native`. */
function fake(cart: Numbers, native = { awaitBeside: [0, 0, 0, 0, 0.1], chainBeside: [0, 0, 0, 0, 0.1] }) {
    return {
        until: async (f: () => Promise<boolean>) => { if (!(await f())) throw new Error("never") },
        read: async () => [`DRAIN ${JSON.stringify(cart)}`],
        eval: async () => JSON.stringify(native),
    }
}

const sliced = { longest: 20, jobsInOneFrame: 2 }
const zeros = [0, 0, 0, 0, 0]

describe("the timer-drain check", () => {
    it("passes the browser's order", async () => {
        await expect(check(fake({ awaitBeside: zeros, chainBeside: zeros, sliced }))).resolves.toBeUndefined()
    })

    // ubuntu-latest, 11 Dec (run 48896358536): one of ten samples went over 1 ms while the page
    // stalled for 285 ms; windows-latest, 12 Nov: 1.6 ms. A broken order reads the neighbour's 8 ms.
    it("passes one sample a busy runner held up", async () => {
        await expect(check(fake({ awaitBeside: zeros, chainBeside: [0, 0, 0, 0, 2.4], sliced: { longest: 285, jobsInOneFrame: 2 } }))).resolves.toBeUndefined()
        await expect(check(fake({ awaitBeside: [0, 0, 0.1, 0, 1.6], chainBeside: zeros, sliced }))).resolves.toBeUndefined()
    })

    it("fails an await that waits for the 8 ms callback beside it", async () => {
        const late = [8.1, 8.0, 8.2, 8.0, 8.1]
        await expect(check(fake({ awaitBeside: late, chainBeside: zeros, sliced }))).rejects.toThrow(/an await beside an 8 ms callback took 8\.2 ms/)
        await expect(check(fake({ awaitBeside: zeros, chainBeside: late, sliced }))).rejects.toThrow(/an await beside an 8 ms callback took 8\.2 ms/)
    })

    it("fails one sample as long as half the neighbour", async () => {
        await expect(check(fake({ awaitBeside: [0, 0, 0, 0, 4], chainBeside: zeros, sliced }))).rejects.toThrow(/took 4\.0 ms/)
    })

    it("fails a typical await over 1 ms", async () => {
        await expect(check(fake({ awaitBeside: [1.5, 1.4, 1.6, 1.2, 0], chainBeside: [1.3, 1.1, 0, 0, 0], sliced }))).rejects.toThrow(/typical await/)
    })

    it("fails ten timers run in one frame", async () => {
        await expect(check(fake({ awaitBeside: zeros, chainBeside: zeros, sliced: { longest: 20, jobsInOneFrame: 10 } }))).rejects.toThrow(/10 of ten 2 ms timers ran in one frame/)
    })
})
