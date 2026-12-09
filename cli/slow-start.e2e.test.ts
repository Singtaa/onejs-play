import { describe, expect, it } from "vitest"
import path from "node:path"
import { start, stop } from "./run.mjs"

/**
 * A real start slowed on purpose (Tachi 8ea9618e): the page loads its
 * container over a link throttled to 2 MB/s, so it takes several times the
 * quiet time ready() allows, and ready() must wait it out because the start
 * keeps moving. Before the container's files were sent with their length and
 * counted as they went, Unity's progress read 0% for the whole download and
 * ready() gave up at the quiet time, the same way a fixed 60 s gave up on a
 * start slowed by load.
 *
 * Needs Chrome and the container on disk (fetched from the site once).
 */
const KEYS = path.resolve(import.meta.dirname, "fixtures", "keys")
const QUIET_MS = 10_000

describe("a start slowed on purpose", () => {
    it("is waited for while its files keep arriving", async () => {
        const game = await start(KEYS)
        try {
            await game.ready()
            await game.browser.send("Network.enable")
            await game.browser.send("Network.setCacheDisabled", { cacheDisabled: true })
            await game.browser.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: 2_000_000, uploadThroughput: 2_000_000 })
            game.browser.console.length = 0
            await game.browser.navigate(game.server.url)
            const began = Date.now()
            await game.ready(QUIET_MS, { capMs: 150_000 })
            expect(Date.now() - began, "the throttled start was not slower than the quiet time, so it proved nothing").toBeGreaterThan(QUIET_MS)
        } finally {
            await stop(game)
        }
    }, 200_000)
})
