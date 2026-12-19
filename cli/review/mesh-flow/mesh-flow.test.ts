import { expect, it } from "vitest"
import check from "./mesh-flow.playtest.mjs"

it("rejects a frozen detail even when the other ring scrolls", async () => {
    let shot = 0
    const game = {
        browser: { send: async () => ({ data: "" }) },
        wait: async () => {},
        until: async () => {},
        eval: async (code: string) => {
            if (code.includes("getImageData")) return JSON.stringify([Array(100).fill(++shot === 3 ? 255 : 0), Array(100).fill(0)])
        },
    }
    await expect(check(game)).rejects.toThrow("premultiplied detail")
})
