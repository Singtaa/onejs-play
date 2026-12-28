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
const CART = (n: number) => `import { Text, mount } from "oj"
for (const from = performance.now(); performance.now() - from < ${START_MS};) { /* a start that is one piece of work */ }
mount(<Text text="build ${n}" />)
`
/** Each document of the cart tells at once when it hears the mouse: one that goes away after a swap would take a list of its own with it. */
const LISTEN = `if (location.pathname.startsWith("/cart")) document.addEventListener("pointermove", () => __heard(String(performance.timeOrigin + performance.now())), true)`
type Message = { method?: string, sessionId?: string, params: any }
type Place = { session?: string, contextId: number }
let browser: any, server: any, root: string, plain: any
let places: Place[] = []
let heard: number[] = []
const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms))
async function run({ session, contextId }: Place, expression: string) {
    const { result, exceptionDetails } = await browser.send("Runtime.evaluate", { expression, contextId, returnByValue: true, awaitPromise: true, userGesture: true }, session)
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    return result.value
}
/** What each of the cart's documents says to an expression, by address. */
async function carts(expression: string): Promise<Record<string, any>> {
    const said: Record<string, any> = {}
    for (const place of [...places]) {
        const address = await run(place, "location.pathname + location.search").catch(() => "")
        if (address.startsWith("/cart")) said[address] = await run(place, expression)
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
    const attach = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }
    /** In place before a document runs, since new code can come up in one that was not there before it. */
    const listen = async (session?: string) => {
        await browser.send("Page.enable", {}, session)
        await browser.send("Runtime.addBinding", { name: "__heard" }, session)
        await browser.send("Page.addScriptToEvaluateOnNewDocument", { source: LISTEN }, session)
    }
    browser.receive = (message: Message) => {
        const { method, sessionId: session, params } = message
        // Every document there is, in the page's process or in one of its own.
        if (method === "Runtime.executionContextCreated") places.push({ session, contextId: params.context.id })
        else if (method === "Runtime.executionContextDestroyed") places = places.filter((p) => p.session !== session || p.contextId !== params.executionContextId)
        else if (method === "Runtime.bindingCalled" && params.name === "__heard") heard.push(Number(params.payload))
        else if (method === "Target.detachedFromTarget") places = places.filter((p) => p.session !== params.sessionId)
        else if (method === "Target.attachedToTarget") {
            const id = params.sessionId, frame = (method: string, what = {}) => browser.send(method, what, id).catch(() => {})
            void Promise.all([frame("Runtime.enable"), frame("Target.setAutoAttach", attach), listen(id).catch(() => {})]).then(() => frame("Runtime.runIfWaitingForDebugger"))
        }
        return receive(message)
    }
    await browser.send("Target.setAutoAttach", attach)
    await listen()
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
    // The cart on screen asks for the mouse after a press, as input.mouse.lock() does; a machine with no mouse skips that call.
    for (const type of ["mousePressed", "mouseReleased"]) await browser.send("Input.dispatchMouseEvent", { type, x: 480, y: 270, button: "left", clickCount: 1 })
    await carts(`location.search === "" && document.querySelector("canvas").requestPointerLock()`)
    for (const from = Date.now(); !await browser.eval("document.pointerLockElement !== null");) {
        expect(Date.now() - from, "the cart never got the mouse").toBeLessThan(10_000)
        await wait(100)
    }
    // A hidden Chrome hands a locked page none of the moves it is sent (0 of 259), so the page makes them itself, on
    // the thread a real mouse's moves come in on.
    await browser.eval(`setInterval(() => document.pointerLockElement?.dispatchEvent(new PointerEvent("pointermove", { pointerType: "mouse", movementX: 1 })), 20)`)
    await browser.eval(`globalThis.__log = []; const exit = Document.prototype.exitPointerLock; Document.prototype.exitPointerLock = function () { __log.push(["exit called", Math.round(performance.now()), new Error().stack]); return exit.call(this) }; for (const t of ["blur","focus"]) addEventListener(t, () => __log.push([t, Math.round(performance.now()), document.activeElement?.src?.slice(-8)])); document.addEventListener("pointerlockchange", () => __log.push(["lock " + !!document.pointerLockElement, Math.round(performance.now())]))`)
    const many = Number(process.env.SWAPS ?? 3)
    const bad: string[] = []
    for (let n = 2; n < 2 + many; n++) {
        await write(n)
        // From before the save to after the swap, both ends counted, so a mouse nobody hears any more is a gap too.
        const now = () => browser.eval("performance.timeOrigin + performance.now()")
        await wait(200)
        heard = []
        const from = await now()
        await browser.eval("__ojLocal.reload(true)")
        await wait(300)
        const at = [from, ...heard, await now()].sort((a, b) => a - b)
        const longest = Math.max(...at.slice(1).map((t, i) => t - at[i]!))
        console.log(`the mouse: build ${n}, ${heard.length} moves heard, longest gap ${Math.round(longest)} ms`)
        const on = await browser.eval("document.pointerLockElement !== null"), log = JSON.stringify(await browser.eval("__log.splice(0)"))
        if (longest > MOST_MS) bad.push(`build ${n} ${longest}`)
        if (!on) { bad.push(`build ${n} lock lost`); console.log("LOST " + log); await carts(`document.querySelector("canvas").requestPointerLock()`); await wait(1500); console.log("again", await browser.eval("document.pointerLockElement !== null")) }
    }
    expect(bad).toEqual([])
}, 900_000)
