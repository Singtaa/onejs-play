import { describe, expect, it } from "vitest"
import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { OWNER_FILE, launch } from "./chrome.mjs"
import { tempRoot } from "./temp.mjs"

/**
 * A browser goes when whoever launched it goes, however that was (Tachi
 * 335379b0). On 9 Dec 2026 mac-slot stopped a pe-playtest sweep with TERM and
 * then KILL, and its headless Chrome ran on orphaned for 28 minutes at 1.4
 * cores: it leads its own process group, so neither signal reached it, and
 * a killed Node runs no exit handler. A caller here is killed the same ways,
 * a library caller and `ojplay test` both, and its browser must be gone within
 * seconds, profile and all, with no next launch to sweep it.
 *
 * Needs Chrome. Mac and Linux: Windows has no process groups to escape.
 */

const ROOT = path.resolve(import.meta.dirname, "..")
const OJ = path.join(ROOT, "cli", "oj.mjs")
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }

/** The browser `owner` started and its profile, once its owner file names it. */
async function browserOf(owner: number, ms = 90_000): Promise<{ browser: number, profile: string }> {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
        for (const name of fs.readdirSync(tempRoot())) {
            const profile = path.join(tempRoot(), name)
            try {
                const mark = JSON.parse(fs.readFileSync(path.join(profile, OWNER_FILE), "utf8"))
                if (mark.owner === owner && alive(mark.browser)) return { browser: mark.browser, profile }
            } catch { /* not a profile, or not yet written */ }
        }
    }
    throw new Error(`process ${owner} started no browser within ${ms / 1000} s`)
}

/** Kills `caller` with each signal in turn, `gapMs` apart, and says whether its browser and profile were gone within `ms`. */
async function stop(caller: ReturnType<typeof spawn>, signals: NodeJS.Signals[], gapMs: number) {
    const { browser, profile } = await browserOf(caller.pid!)
    for (const signal of signals) {
        try { process.kill(caller.pid!, signal) } catch { /* already gone */ }
        await sleep(gapMs)
    }
    for (const end = Date.now() + 10_000; Date.now() < end && (alive(browser) || fs.existsSync(profile)); await sleep(100)) { /* waiting */ }
    const left = { browser: alive(browser), profile: fs.existsSync(profile) }
    if (left.browser) try { process.kill(-browser, "SIGKILL") } catch { /* gone after all */ }
    fs.rmSync(profile, { recursive: true, force: true })
    return left
}

describe.skipIf(process.platform === "win32")("a browser whose caller is stopped", () => {
    it("goes with a library caller killed outright", async () => {
        const script = `import { launch } from ${JSON.stringify(path.join(ROOT, "cli", "chrome.mjs"))}; await launch({ headless: true }); setInterval(() => {}, 1000)`
        const caller = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: "ignore" })
        expect(await stop(caller, ["SIGKILL"], 0)).toEqual({ browser: false, profile: false })
    }, 120_000)

    it("leaves no watcher behind a browser closed as usual", async () => {
        const browser = await launch({ headless: true })
        const profile = browser.profile
        const watching = () => spawnSync("ps", ["-ax", "-o", "command="], { encoding: "utf8" }).stdout.split("\n").filter((line) => line.includes("oj-chrome-watch") && line.includes(profile))
        expect(watching()).toHaveLength(1)
        await browser.close()
        await sleep(200)
        expect(watching()).toEqual([])
    }, 120_000)

    it("goes with an oj test stopped by TERM and then KILL mid-run", async () => {
        const caller = spawn(process.execPath, [OJ, "test", "--root", path.join(ROOT, "examples", "starter"), "--for", "60"], { stdio: "ignore" })
        expect(await stop(caller, ["SIGTERM", "SIGKILL"], 50)).toEqual({ browser: false, profile: false })
    }, 120_000)
})
