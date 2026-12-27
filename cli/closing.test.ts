import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { chromesOnMachine, discard } from "./chrome.mjs"
import { CLOSE_MS, Closing, HUNG, Hung, LEFT_MS, alive, closingHung, leave, left, removeWithin } from "./closing.mjs"
import { makeTemp } from "./temp.mjs"
import { cleanCommit } from "./pipelines.mjs"

/** A process that never exits by itself, its command line naming `profile` as Chrome's do. */
function neverDies(profile: string) {
    return spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", "--", `--user-data-dir=${profile}`], { stdio: "ignore", detached: process.platform !== "win32" })
}

/** A command that never returns, as taskkill, tasklist and PowerShell did not while a stalled Chrome held windows-latest (22 Nov). */
const NEVER_RETURNS: [string, string[]] = [process.execPath, ["-e", "setInterval(() => {}, 1000)"]]

/**
 * A process list that prints `rows`, in place of the machine's own (left): on
 * windows-latest a cold PowerShell listing took 15 s and more (10 and 11 Dec),
 * failing these tests on its time and on its answer.
 */
const lists = (...rows: string[]): [string, string[]] => [process.execPath, ["-e", `process.stdout.write(${JSON.stringify(rows.join("\n"))})`]]

/** Resolves once `child` is running, failing the test if it has already gone, so a test of what outlives a kill never measures nothing. */
async function running(child: ReturnType<typeof neverDies>) {
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(child.exitCode, "the child that never dies has died, so this test would measure nothing").toBe(null)
    return child.pid!
}

const started: { kill: () => void }[] = []
afterEach(() => {
    for (const child of started.splice(0)) child.kill()
})

describe("leaving with an exit code", () => {
    const read = (args: string[]) => new Promise<{ code: number | null, out: string }>((resolve) => {
        const child = spawn(process.execPath, args)
        let out = ""
        child.stdout.on("data", (d) => { out += d })
        child.on("close", (code) => resolve({ code, out }))
    })
    const closing = JSON.stringify(new URL("./closing.mjs", import.meta.url).href)

    it("lets a program that started it read every byte first", async () => {
        const said = await read(["--input-type=module", "-e", `import { leave } from ${closing}; process.stdout.write("x".repeat(3_000_000) + "end"); leave(4)`])
        expect([said.code, said.out.length, said.out.slice(-3)]).toEqual([4, 3_000_003, "end"])
    })

    it("shows the last line of --help to such a program", async () => {
        expect((await read([path.join(import.meta.dirname, "oj.mjs"), "--help"])).out).toMatch(/\nojplay \d+\.\d+\.\d+\n$/)
    })

    it("does not wait past its limit for a reader that never reads, nor at all for one that went away", async () => {
        const stream = (write: (text: string, done: () => void) => void) => {
            const heard: (() => void)[] = []
            return { on: (_: string, fn: () => void) => { heard.push(fn) }, write: (text: string, done: () => void) => write(text, done), fail: () => heard.forEach((fn) => fn()) }
        }
        const codes: number[] = []
        const began = Date.now()
        await leave(5, { streams: [stream(() => {})], ms: 50, exit: (code: number) => { codes.push(code) } })
        expect(Date.now() - began).toBeGreaterThanOrEqual(45)
        const away = stream(() => { away.fail() })
        await leave(6, { streams: [away], exit: (code: number) => { codes.push(code) } })
        expect(codes).toEqual([5, 6])
    })
})

describe("closing a run", () => {
    it("says nothing when every step is quick", () => {
        let t = 0
        const closing = new Closing(() => t)
        closing.step("chrome", () => { t += 300 })
        closing.step("profile", () => { t += 100 })
        expect(closing.line()).toBe(null)
    })

    it("says each step's length when one is slow", () => {
        let t = 0
        const closing = new Closing(() => t)
        closing.step("chrome", () => { t += 3100 })
        closing.step("profile", () => { t += 200 })
        expect(closing.line()).toBe("closing: chrome 3.1 s, profile 0.2 s")
        expect(closingHung(`[ojplay] passed\n[ojplay] ${closing.line()}\n`)).toBe(null)
    })

    it("says a step that did not finish as hung, by name, and the sweep reads it", () => {
        let t = 0
        const closing = new Closing(() => t)
        closing.step("chrome", () => { t += CLOSE_MS; throw new Hung("chrome did not exit; left: 41 main") })
        closing.step("profile", () => { t += 100 })
        expect(closing.line()).toBe(`${HUNG} chrome: chrome did not exit; left: 41 main (chrome 20.0 s, profile 0.1 s)`)
        expect(closingHung(`[ojplay] passed\n[ojplay] ${closing.line()}\n`)).toBe(`[ojplay] ${closing.line()}`)
    })

    // On 22 Nov (CI 45006506698) a close spent 15.0 s asking Chrome for its list and said nothing of why.
    it("says what a slow step resolved to beside its length", async () => {
        let t = 0
        const closing = new Closing(() => t)
        await closing.stepAsync("list", async () => { t += 15_000; return "the browser's socket did not open in 5 s" })
        await closing.stepAsync("chrome", async () => { t += 100 })
        expect(closing.line()).toBe("closing: list 15.0 s (the browser's socket did not open in 5 s), chrome 0.1 s")
    })

    it("counts a synchronous step that took past the limit as hung, since it could not be stopped", () => {
        let t = 0
        const closing = new Closing(() => t)
        closing.step("profile", () => { t += CLOSE_MS + 900 })
        expect(closing.line()).toMatch(new RegExp(`^${HUNG} profile: took 20\\.9 s, past 20 s`))
    })

    it("lets an error that is not a hang go on", () => {
        const closing = new Closing()
        expect(() => closing.step("chrome", () => { throw new Error("own") })).toThrow("own")
    })

    it("gives up on a folder that is not deleted in time, and says where it was left", async () => {
        const dir = makeTemp("oj-close-")
        try {
            const closing = new Closing()
            const slow = fs.promises.rm
            // A delete that never finishes, as one held by a process that will not let go.
            fs.promises.rm = () => new Promise(() => {})
            try {
                await closing.stepAsync("profile", () => removeWithin(dir, 50))
            } finally {
                fs.promises.rm = slow
            }
            expect(closing.line()).toMatch(new RegExp(`^${HUNG} profile: not deleted in 0.05 s; left at `))
            expect(closing.line()).toContain(dir)
        } finally {
            fs.rmSync(dir, { recursive: true, force: true })
        }
    })

    // A git that never answers, first on PATH. Windows' spawn finds no script
    // of this kind without a shell, so it is asked where it can be.
    it.skipIf(process.platform === "win32")("gives up on a git that does not answer, naming it", () => {
        const bin = makeTemp("oj-close-git-")
        const was = process.env.PATH
        try {
            fs.writeFileSync(path.join(bin, "git"), "#!/bin/sh\nexec sleep 60\n", { mode: 0o755 })
            process.env.PATH = `${bin}${path.delimiter}${was}`
            const closing = new Closing()
            const began = Date.now()
            closing.step("record", () => { cleanCommit(bin, { timeoutMs: 300 }) })
            expect(Date.now() - began).toBeLessThan(5000)
            expect(closing.line()).toMatch(new RegExp(`^${HUNG} record: git rev-parse did not answer in 0.3 s`))
        } finally {
            process.env.PATH = was
            fs.rmSync(bin, { recursive: true, force: true })
        }
    })

    // On 22 Nov (onejs-play CI 45004068212) both hung closes said "left:
    // nothing" from a PowerShell that had run out of its time, and a stalled
    // run's tasklist counted 0 Chrome processes beside Chrome's own 13.
    it("says a process list that did not answer as not listed, never as nothing left", () => {
        expect(left("oj-chrome-anything", { lister: NEVER_RETURNS, timeoutMs: 300 })).toMatch(/^could not be listed \(node(\.exe)? did not answer in 0\.3 s\)$/)
        expect(chromesOnMachine({ lister: NEVER_RETURNS, timeoutMs: 300 })).toMatch(/^uncounted Chrome processes \(node(\.exe)? did not answer in 0\.3 s\)$/)
    })

    it("ends each process Chrome listed itself, and says nothing when they are all gone", async () => {
        const profile = makeTemp("oj-close-profile-")
        const browser = neverDies(profile), gpu = neverDies(profile)
        started.push(browser, gpu)
        const tree = [{ id: await running(browser), type: "browser" }, { id: await running(gpu), type: "gpu-process" }]
        const closing = new Closing()
        await discard(browser, profile, closing, { known: { list: tree }, timeoutMs: 5000 })
        expect(closing.steps.map((s) => s.hung)).toEqual([null, null])
        expect(alive(browser.pid!) || alive(gpu.pid!), "a process Chrome listed outlived the close").toBe(false)
    }, 30_000)

    /**
     * The longest a hung close may take: each bounded wait it makes (`waits`
     * of `timeoutMs`: the kill or the walk, and the profile's removal), the
     * list of what was left, which has its own bound (LEFT_MS), and 3 s for
     * the rest. Not a flat 10 s: on 10 Dec windows-latest's PowerShell took
     * 13.6 s to list, inside LEFT_MS's 15, and a close that kept every bound
     * failed at 16.6 s. What this guards is a close that waits on the process
     * itself, which would run to the test's 30 s timeout.
     */
    const closeCeiling = (timeoutMs: number, waits = 1) => (waits + 1) * timeoutMs + LEFT_MS + 3000

    it("returns with the verdict when a process outlives its kill, listing Chrome's tree before and what is left after", async () => {
        const profile = makeTemp("oj-close-profile-")
        const browser = neverDies(profile), gpu = neverDies(profile)
        started.push(browser, gpu)
        const tree = [{ id: await running(browser), type: "browser" }, { id: await running(gpu), type: "gpu-process" }]
        // A kill that lands on the browser and not on its GPU process.
        const end = (pid: number) => { if (pid === browser.pid) process.kill(pid, "SIGKILL") }
        const began = Date.now()
        const closing = new Closing()
        // The list names the GPU process as Chrome's command line would, so the line can only read "gpu-process" from this list.
        const lister = lists(`${gpu.pid} chrome --type=gpu-process --user-data-dir=${profile}`)
        await discard(browser, profile, closing, { known: { list: tree }, end, lister, timeoutMs: 1500 })
        expect(Date.now() - began, "the close waited on a process that does not die").toBeLessThan(closeCeiling(1500))
        const line = closing.line()!
        expect(line).toContain(`${HUNG} chrome: 1 of Chrome's 2 processes outlived the kill by 1.5 s: ${gpu.pid} gpu-process; before it, Chrome listed ${browser.pid} browser, ${gpu.pid} gpu-process; by its profile, left: ${gpu.pid} gpu-process; `)
        expect(line).toMatch(/ GB free/)
        expect(closingHung(`[ojplay] ${line}`)).not.toBe(null)
    }, 30_000)

    it("walks the tree when Chrome could not list it, and returns when that walk never does", async () => {
        const profile = makeTemp("oj-close-profile-")
        const child = neverDies(profile)
        started.push(child)
        await running(child)
        const began = Date.now()
        const closing = new Closing()
        await discard(child, profile, closing, { known: { failed: "the browser's socket did not open in 5 s" }, killWith: NEVER_RETURNS, lister: lists(), timeoutMs: 1500 })
        expect(Date.now() - began, "the close waited on a kill that never returns").toBeLessThan(closeCeiling(1500, 2))
        const line = closing.line()!
        expect(line).toMatch(new RegExp(`^${HUNG} chrome: node(\\.exe)? of ${child.pid} did not return in 1\\.5 s; before it, Chrome's own list could not be asked \\(the browser's socket did not open in 5 s\\); by its profile, left: `))
        expect(fs.existsSync(profile), "the profile is still deleted after a hung kill").toBe(false)
    }, 30_000)
})
