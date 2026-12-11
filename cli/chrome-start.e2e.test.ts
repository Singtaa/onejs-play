import { describe, expect, it } from "vitest"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import os from "node:os"
import { findChrome, launch } from "./chrome.mjs"
import { makeTemp } from "./temp.mjs"

/**
 * A start that reads DevToolsActivePort before Chrome has finished writing it
 * (onejs-play #9). Chrome creates the file and then writes it, with no rename
 * between; under a sweep's load a start read it empty, took the port to be 0,
 * and asked that port for the whole of STARTUP_MS before failing with "offered
 * no page", on whichever cart it happened to.
 *
 * Load only makes the window wide enough to land in, so this makes the read
 * land there every time: a wrapper named as OJ_CHROME leaves the file as an
 * early read finds it, then starts the real Chrome, which writes it whole a
 * moment later. Before the fix each case failed at 90 s with the sweep's own
 * line; a start waits for the whole file and is up in a second or two.
 *
 * Needs Chrome, as `ojplay run` does. The wrapper is a shell script, so not
 * on Windows.
 */

// On every platform, Windows above all: there Chrome raises its GPU threads,
// and software drawing at that priority starved the runner (lowerDrawing).
describe("a headless start that draws in software", () => {
    it("puts its GPU process below normal priority", async () => {
        const said: string[] = []
        const browser = await launch({ headless: true, say: (line: string) => said.push(line) })
        try {
            expect(said).toContain("drawing below normal priority")
            const known = await browser.processes()
            const gpu = (known.list ?? []).filter((p: { type: string }) => p.type === "GPU")
            expect(gpu.length, `Chrome listed no GPU process: ${JSON.stringify(known)}`).toBeGreaterThan(0)
            for (const p of gpu) expect(os.getPriority(p.id)).toBe(os.constants.priority.PRIORITY_BELOW_NORMAL)
        } finally {
            await browser.close()
        }
    }, 120_000)
})

const PLANTED = ["", "5"]

describe.skipIf(process.platform === "win32")("a start that reads the port file early", () => {
    for (const planted of PLANTED) {
        it(`starts well inside the deadline when the file first reads ${JSON.stringify(planted)}`, async () => {
            const real = findChrome()
            const dir = makeTemp("oj-early-port-")
            const wrapper = path.join(dir, "chrome")
            fs.writeFileSync(wrapper, [
                "#!/bin/sh",
                `for a in "$@"; do case "$a" in --user-data-dir=*) profile="\${a#--user-data-dir=}";; esac; done`,
                `printf '%s' '${planted}' > "$profile/DevToolsActivePort"`,
                `exec '${real.replaceAll("'", "'\\''")}' "$@"`,
                "",
            ].join("\n"), { mode: 0o755 })
            const before = process.env.OJ_CHROME
            process.env.OJ_CHROME = wrapper
            const began = Date.now()
            try {
                const browser = await launch({ profilePrefix: "oj-chrome-early-port-" })
                await browser.close()
                expect(Date.now() - began).toBeLessThan(30_000)
            } finally {
                if (before === undefined) delete process.env.OJ_CHROME
                else process.env.OJ_CHROME = before
                fs.rmSync(dir, { recursive: true, force: true })
            }
        }, 120_000)
    }
})

/**
 * A kept profile (launch's `profile`): what a page stores on one launch is
 * there on the next, as the cart store needs. A headless page used to open
 * off the record whatever the profile, so its storage lived in memory and
 * every launch started empty (Win 004, 11 Dec 2026).
 */
describe("a kept profile", () => {
    it("keeps what a page stored for the next launch, and is not removed", async () => {
        const server = http.createServer((_, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end("<!doctype html><title>kept</title>") })
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
        const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`
        const profile = path.join(makeTemp("oj-kept-profile-test-"), "profile")
        const visit = async (expression: string) => {
            const browser = await launch({ profile })
            try {
                await browser.navigate(url)
                return await browser.eval(`new Promise((resolve) => { const go = () => resolve(${expression}); document.readyState === "complete" ? go() : addEventListener("load", go) })`)
            } finally {
                await browser.close()
            }
        }
        try {
            expect(await visit(`(localStorage.setItem("kept", "yes"), localStorage.getItem("kept"))`)).toBe("yes")
            expect(fs.existsSync(profile)).toBe(true)
            expect(await visit(`localStorage.getItem("kept")`)).toBe("yes")
        } finally {
            server.close()
            fs.rmSync(path.dirname(profile), { recursive: true, force: true })
        }
    }, 120_000)
})
