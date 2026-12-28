import { describe, expect, it } from "vitest"
import { Game } from "./run.mjs"

/*
 * Game.ready() against a page whose start is slowed on purpose (Tachi
 * 8ea9618e). Under load an `ojplay test` now and then gave up at a fixed 60 s
 * with "the cart did not start within 60s" and nothing else, while every
 * other start of the same cart took seconds: about 2 in 140 runs on 9 Dec,
 * at load 14 to 60. A start that is still moving is waited for; one that has
 * stopped moving fails, saying where the page stopped.
 */

/** A page whose status line reads `stages[i]` from `at[i]` ms after it opened, and that says ready at `readyAt` ms. */
function page({ stages, at, readyAt = Infinity }: { stages: string[], at: number[], readyAt?: number }) {
    const opened = Date.now()
    const console: { level: string, text: string }[] = []
    let frame = 0
    const browser = {
        listeners: new Set(),
        console,
        async eval(expression: string) {
            const t = Date.now() - opened
            if (t >= readyAt && !console.some((l) => l.text.startsWith("[oj-local] "))) console.push({ level: "log", text: "[oj-local] ready 12" })
            if (expression.includes("time.frame")) return ++frame
            let i = 0
            while (i + 1 < at.length && t >= at[i + 1]) i++
            return JSON.stringify({ shown: stages[i], at: t / 1000, ojPlay: "undefined", files: [] })
        },
    }
    // ready() reads the console between looks at the page; a look is what moves this page's clock.
    const tick = setInterval(() => { void browser.eval("") }, 20)
    const game = new Game({ root: ".", browser, server: {}, manifest: {}, say: () => {} })
    return { game, done: () => clearInterval(tick) }
}

describe("a cart's start", () => {
    it("is waited for while the page is still moving, past the quiet time", async () => {
        const { game, done } = page({ stages: ["loading runtime 10%", "loading runtime 40%", "loading runtime 70%", "starting"], at: [0, 300, 600, 900], readyAt: 1200 })
        try {
            await expect(game.ready(500, { capMs: 5000 })).resolves.toBe(12)
        } finally { done() }
    })

    it("fails once the page has stopped moving, saying where it stopped", async () => {
        const { game, done } = page({ stages: ["loading runtime 10%", "loading runtime 40%"], at: [0, 200] })
        const began = Date.now()
        try {
            await expect(game.ready(500, { capMs: 5000 })).rejects.toThrow(/nothing moved for 0\.5 s.*"loading runtime 40%"/)
            expect(Date.now() - began).toBeLessThan(2000)
        } finally { done() }
    })

    it("fails at the cap even while it moves, saying so", async () => {
        const stages = Array.from({ length: 40 }, (_, i) => `loading runtime ${i}%`)
        const { game, done } = page({ stages, at: stages.map((_, i) => i * 100) })
        try {
            await expect(game.ready(500, { capMs: 1500 })).rejects.toThrow(/did not start within 1\.5 s/)
        } finally { done() }
    })
})
