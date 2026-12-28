import { afterAll, beforeAll, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import { launch } from "./chrome.mjs"
import { build } from "./game.mjs"
import { ensureRuntime, serve, streamingFetcher } from "./local.mjs"
import { siteOrigin, version } from "./site.mjs"
import { makeTemp } from "./temp.mjs"

/**
 * The mouse of a cart that holds it, while new code starts under `ojplay run --watch` (issue #31).
 *
 * The page around the cart's two frames holds the mouse and passes it on. It used to share the first frame's thread,
 * so at every second save the mouse waited for the new code's whole start. The cart here takes a second to start, in
 * the real container. A long gap in what the shown cart hears is that wait; a runner that draws in software has gaps
 * of its own, so the line is far under the second and far over a slow picture.
 *
 * And what a cart kept in the browser before is still there, since the page moved and the cart's address did not.
 */
const START_MS = 1000
const MOST_MS = 400
const CART = (n: number) => `import { Text, input, mount } from "oj"
const g = globalThis as any
for (const from = performance.now(); performance.now() - from < ${START_MS};) { /* a start that is one piece of work */ }
if (!g.__heardMouse) { g.__heardMouse = []; g.document.addEventListener("pointermove", () => g.__heardMouse.push(performance.timeOrigin + performance.now()), true) }
input.mouse.lock()
mount(<Text text="build ${n}" />)
`
type Message = { method?: string, params: { sessionId: string } }
let browser: any, server: any, root: string, plain: any
const sessions: string[] = []
const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms))
async function run(session: string, expression: string) {
    const { result, exceptionDetails } = await browser.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, session)
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    return result.value
}
/** What each of the cart's documents says to an expression, by address. */
async function carts(expression: string): Promise<Record<string, any>> {
    const said: Record<string, any> = {}
    for (const id of sessions) {
        const address = await run(id, "location.pathname + location.search").catch(() => "")
        if (address.startsWith("/cart")) said[address] = await run(id, expression)
    }
    return said
}
async function write(n: number) {
    fs.writeFileSync(path.join(root, "index.tsx"), CART(n))
    server.bundle = (await build(root, { keepNames: true })).code
}

beforeAll(async () => {
    root = makeTemp("ojplay-mouse-")
    fs.writeFileSync(path.join(root, "oj.json"), JSON.stringify({ name: "Mouse" }))
    const site = siteOrigin(), { runtime } = await version()
    const folder = await ensureRuntime(site, runtime, () => {})
    const parts = { runtime: folder, root, manifest: { name: "Mouse", runtime }, site, fetchStreaming: streamingFetcher(site, runtime) }
    plain = await serve({ ...parts, bundle: () => "" })
    const port = Number(new URL(plain.url).port)
    browser = await launch({ window: [960, 540] })
    // The cart without --watch leaves something in the browser, and its server goes.
    await browser.navigate(new URL("/bundle.js", plain.url).href)
    await browser.eval("localStorage.setItem('best', '42')")
    await browser.navigate("about:blank")
    plain.close()
    server = await serve({ ...parts, port, watching: true, bundle: () => server.bundle })
    await write(1)
    const receive = browser.receive.bind(browser)
    const attach = { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }
    browser.receive = (message: Message) => {
        if (message.method !== "Target.attachedToTarget") return receive(message)
        sessions.push(message.params.sessionId)
        browser.send("Target.setAutoAttach", attach, message.params.sessionId).catch(() => {})
    }
    await browser.send("Target.setAutoAttach", attach)
    await browser.navigate(server.url)
}, 300_000)
afterAll(async () => { await browser?.close(); server?.close(); plain?.close() })

it("goes on while new code starts in either frame, and the cart finds what it kept", async () => {
    // Two frames, the second kept ready.
    for (const from = Date.now(); Object.keys(await carts("1")).length < 2;) {
        expect(Date.now() - from, "the two frames never came up: " + JSON.stringify(await carts("document.body.innerText"))).toBeLessThan(120_000)
        await wait(500)
    }
    await wait(3000)
    expect(await carts("localStorage.getItem('best')")).toEqual({ "/cart": "42", "/cart?apart": "42" })
    let x = 200
    const move = () => browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 200 + (x++ % 400), y: 200 })
    for (const from = Date.now(); !await browser.eval("document.pointerLockElement !== null");) {
        expect(Date.now() - from, "the cart never got the mouse").toBeLessThan(30_000)
        for (const type of ["mousePressed", "mouseReleased"]) await browser.send("Input.dispatchMouseEvent", { type, x: 480, y: 270, button: "left", clickCount: 1 })
        await wait(300)
    }
    for (const n of [2, 3, 4]) {
        await write(n)
        await carts("globalThis.__heardMouse && (__heardMouse.length = 0)")
        let over = false
        const swap = browser.eval("__ojLocal.reload(true)").finally(() => { over = true })
        // Not waited for: a page that stands still answers a move late, and the next ones must be on their way.
        const sent: Promise<unknown>[] = []
        while (!over) { sent.push(move().catch(() => {})); await wait(20) }
        await swap
        await Promise.all(sent)
        await wait(300)
        const heard = Object.values(await carts("globalThis.__heardMouse || []")).flat().sort((a: number, b: number) => a - b) as number[]
        const longest = Math.max(...heard.slice(1).map((t, i) => t - heard[i]!))
        console.log(`the mouse: build ${n}, ${sent.length} moves sent, ${heard.length} heard, longest gap ${Math.round(longest)} ms`)
        expect(heard.length, "the mouse reached no cart").toBeGreaterThan(10)
        expect(longest, `build ${n}`).toBeLessThan(MOST_MS)
        expect(await browser.eval("document.pointerLockElement !== null"), "the lock was lost").toBe(true)
    }
}, 240_000)
