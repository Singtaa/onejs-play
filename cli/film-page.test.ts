import { describe, expect, it } from "vitest"
import vm from "node:vm"
import { filmScript } from "./film-page.mjs"

/** A page of its own with a clock the test winds, a real one as far as the script can tell. */
function page() {
    let real = 1000, id = 0
    const later: Array<{ id: number, at: number, fn: () => void }> = []
    const errors: unknown[] = []
    const sandbox: Record<string, any> = {
        performance: { now: () => real },
        requestAnimationFrame: (fn: (t: number) => void) => { later.push({ id: ++id, at: real + 16, fn: () => fn(real) }); return id },
        setTimeout: (fn: () => void, ms = 0) => { later.push({ id: ++id, at: real + ms, fn }); return id },
        clearTimeout: () => {},
        MessageChannel: class {
            port1 = { onmessage: () => {} }
            port2 = { postMessage: () => { later.push({ id: ++id, at: real, fn: () => this.port1.onmessage() }) } }
        },
        reportError: (error: unknown) => errors.push(error),
        console,
    }
    const context = vm.createContext(sandbox)
    vm.runInContext(filmScript({ minutes: 1 }), context)
    /** Lets `ms` of real time go by. */
    const wind = async (ms: number) => {
        const end = real + ms
        for (;;) {
            for (let i = 0; i < 20; i++) await Promise.resolve()
            const next = later.filter((l) => l.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0]
            if (next === undefined) break
            later.splice(later.indexOf(next), 1)
            real = Math.max(real, next.at)
            next.fn()
        }
        real = end
    }
    const run = (code: string) => vm.runInContext(code, context)
    const step = async (count = 1) => { for (let i = 0; i < count; i++) { const done = run("__ojFilm.step()"); await wind(40); await done } }
    return { run, wind, step, errors }
}

describe("a film's clock", () => {
    it("is the real one until it is frozen, and then stands still between steps", async () => {
        const p = page()
        expect(p.run("performance.now()")).toBe(1000)
        await p.wind(500)
        expect(p.run("performance.now()")).toBe(1500)
        p.run("__ojFilm.freeze(50)")
        const from = p.run("Date.now()")
        await p.wind(5000)
        expect(p.run("performance.now()")).toBe(1500)
        await p.step(3)
        expect(p.run("performance.now()")).toBe(1560)
        expect(p.run("Date.now()") - from).toBe(60)
        expect(p.run("new Date().getTime()") - from).toBe(60)
        expect(p.run("new Date(5).getTime()")).toBe(5)
    })

    it("runs each frame callback once a step, one asked for meanwhile in the next, and one cancelled never", async () => {
        const p = page()
        p.run("__ojFilm.freeze(50)")
        p.run(`globalThis.at = []; globalThis.never = 0
            ;(function loop(t) { if (t) at.push(t); requestAnimationFrame(loop) })()
            requestAnimationFrame(() => cancelAnimationFrame(other)); globalThis.other = requestAnimationFrame(() => never++)`)
        await p.step(3)
        expect(p.run("at.join()")).toBe("1020,1040,1060")
        expect(p.run("never")).toBe(0)
    })

    it("fires timers by its own time, in the order they were due, ones set before it froze included", async () => {
        const p = page()
        p.run(`globalThis.rang = []; const ring = (name) => rang.push(name + "@" + performance.now())
            setTimeout(ring, 50, "early"); setInterval(ring, 20, "every"); globalThis.off = setTimeout(ring, 30, "off")
            __ojFilm.freeze(50); setTimeout(ring, 30, "late"); setTimeout(() => setTimeout(ring, 5, "chained"), 32); clearTimeout(off)`)
        await p.wind(1000)
        expect(p.run("rang.join()")).toBe("")
        await p.step(3)
        expect(p.run("rang.join()")).toBe("every@1020,late@1040,every@1040,chained@1060,early@1060,every@1060")
    })

    it("lets a timer that waits for nothing run while it stands still", async () => {
        const p = page()
        p.run("__ojFilm.freeze(50); globalThis.ran = 0; setTimeout(() => ran++, 0)")
        await p.wind(10)
        expect(p.run("ran")).toBe(1)
    })

    it("goes on past a callback that throws, and says it threw", async () => {
        const p = page()
        p.run(`__ojFilm.freeze(50); globalThis.after = 0; requestAnimationFrame(() => { throw new Error("bang") }); requestAnimationFrame(() => after++)`)
        await p.step()
        expect(p.run("after")).toBe(1)
        expect(String(p.errors[0])).toContain("bang")
    })

    it("gives a cart that compiles its programs the real time that takes, outside the film", async () => {
        const p = page()
        p.run(`globalThis.__ojPlay = { runtime: { oj: { holding: true } } }; globalThis.frames = 0
            ;(function loop() { frames++; requestAnimationFrame(loop) })(); __ojFilm.freeze(50)`)
        const step = p.run("__ojFilm.step()")
        await p.wind(1000)
        expect(p.run("performance.now()")).toBeGreaterThan(1900)
        const held = p.run("performance.now()"), before = p.run("frames")
        expect(before).toBeGreaterThan(50)
        p.run("__ojPlay.runtime.oj.holding = false")
        await p.wind(100)
        await step
        expect(p.run("performance.now()") - held).toBeLessThan(40)
    })

    it("has no sound to give when nothing played", async () => {
        const p = page()
        p.run("__ojFilm.freeze(50)")
        await p.step(2)
        expect(await p.run("__ojFilm.listen()")).toBe(0)
    })
})
