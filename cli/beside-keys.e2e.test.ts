import { afterAll, beforeAll, describe, expect, it } from "vitest"
import http from "node:http"
import type { AddressInfo } from "node:net"
import { launch } from "./chrome.mjs"
import { APART, BESIDE_PAGE } from "../host/beside.mjs"

/**
 * Who has the keys in a real browser, when a page (the site's editor) holds the page that holds the two copies of
 * a cart. Four documents pass them on, each in a process of its own as on the site, and no fake of ours knows when
 * the browser is done giving them. The carts are stand-ins without an engine that answer the host's words.
 */
const CART = `<body style="margin:0"><canvas id="canvas" tabindex="-1" style="width:100%;height:100vh;display:block"></canvas><script>
const tell = (type, payload = {}) => parent.postMessage({ source: "oj-frame", type, payload }, "*")
addEventListener("focus", () => { if (document.activeElement === null || document.activeElement === document.body) canvas.focus() })
canvas.onmousedown = () => canvas.focus()
addEventListener("message", ({ data: { source, type, payload } }) => {
    if (source !== "oj-host") return
    if (type === "first") tell(payload.source === null ? "empty" : "ready", { ms: 1, apart: location.search.includes("apart"), beside: true })
    if (type === "ask") tell("answer " + payload.name, { value: payload.name === "drawn" ? null : false })
    if (type === "leave") tell("left", { left: { state: "s", now: 1, held: [] }, touched: true })
    if (type === "start") {
        tell("started", { ms: 1 })
        requestAnimationFrame(() => tell("live"))
    }
    if (type === "shown" && payload.focus && document.hasFocus()) canvas.focus()
})
tell("here")
</script>`
const holderAround = (carts: string) => `<body style="margin:0"><script>${BESIDE_PAGE}
const beside = makeBeside({ frame: "${carts}/cart", apart: "${carts}/cart?apart", into: document.body, hear() {} })
beside.first("one").then(() => { globalThis.up = true })
</script>`

type Session = { method?: string, params: { sessionId: string } }
let browser: any, server: http.Server, around: http.Server
const sessions: string[] = []
const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms))
async function run(session: string, expression: string) {
    const { result, exceptionDetails } = await browser.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, session)
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    return result.value
}
/** The session of the document at an address: a frame in a process of its own is attached before it has one. */
async function sessionOf(address: string): Promise<string> {
    for (let i = 0; i < 100; i++) {
        for (const id of sessions) if (await run(id, "location.pathname + location.search").catch(() => "") === address) return id
        await wait(100)
    }
    throw new Error("no document of its own at " + address)
}
/** Which of the two carts has the keys: 0, 1, or none. */
async function keys(first: string, second: string | null) {
    await wait(250)
    const has = "document.hasFocus() && document.activeElement === document.getElementById('canvas')"
    const one = await run(first, has), other = second !== null && await run(second, has)
    return one && other ? "both" : one ? 0 : other ? 1 : "none"
}
/** Each document's own word on the keys, from the outer page in: whether it has the focus, and what in it. */
async function chain(holder: string, first: string, second: string | null) {
    const own = "document.hasFocus() + ' ' + (document.activeElement?.id || document.activeElement?.getAttribute('src') || document.activeElement?.tagName)"
    return `page ${await browser.eval(own)}, holder ${await run(holder, own)}, first ${await run(first, own)}, second ${second === null ? "not up" : await run(second, own)}`
}
/** The same once `want` has them, or after 10 s whoever does. Late is said: a busy machine is slow to hand them over. */
async function keysOnce(want: number, holder: string, first: string, second: string | null) {
    const from = Date.now()
    let has = await keys(first, second)
    for (; has !== want && Date.now() - from < 10_000;) has = await keys(first, second)
    if (Date.now() - from > 1000) console.log(`the keys: ${has} after ${Date.now() - from} ms, ${want} wanted: ${await chain(holder, first, second)}`)
    return has
}
async function click(x: number, y: number) {
    for (const type of ["mousePressed", "mouseReleased"]) await browser.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 })
}

describe("the keys, in a browser", () => {
    beforeAll(async () => {
        const at = (s: http.Server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`
        around = http.createServer((_, response) => {
            response.writeHead(200, { "content-type": "text/html", ...APART })
            response.end(holderAround(at(server)))
        }).listen(0)
        await new Promise((ok) => around.once("listening", ok))
        server = http.createServer((request, response) => {
            const headers: Record<string, string> = { "content-type": "text/html" }
            if (request.url === "/cart?apart") Object.assign(headers, APART)
            response.writeHead(200, headers)
            if (request.url!.startsWith("/cart")) response.end(CART)
            // Another site than the frame's, as the editor's page is.
            else response.end(`<input id="code"><iframe id="game" src="${at(around)}/holder" style="display:block;width:600px;height:400px;border:0"></iframe><input id="after">`)
        }).listen(0)
        await new Promise((ok) => server.once("listening", ok))
        browser = await launch({ window: [800, 600] })
        const receive = browser.receive.bind(browser)
        const attach = { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }
        browser.receive = (message: Session) => {
            if (message.method !== "Target.attachedToTarget") return receive(message)
            sessions.push(message.params.sessionId)
            browser.send("Target.setAutoAttach", attach, message.params.sessionId).catch(() => {})
        }
        await browser.send("Target.setAutoAttach", attach)
        await browser.navigate(`http://localhost:${(server.address() as AddressInfo).port}/`)
    }, 120_000)
    afterAll(async () => { await browser?.close(); server?.close(); around?.close() })

    it("go to the cart on screen and to nothing else, before and after new code comes in", async () => {
        const holder = await sessionOf("/holder")
        for (let i = 0; i < 100 && !await run(holder, "globalThis.up === true"); i++) await wait(100)
        const first = await sessionOf("/cart")
        const give = () => browser.eval("game.focus()"), type = () => browser.eval("game.blur(); code.focus()")

        // Chrome gives every click to the page around the frame until the frame is known to it: 0.7 to 2.1 s after this
        // page is up on a Windows runner (December 2026), with no new code in sight.
        await browser.eval("globalThis.outside = true; addEventListener('mousedown', () => { outside = true })")
        for (const from = Date.now(); await browser.eval("outside");) {
            expect(Date.now() - from, "no click reached the frame").toBeLessThan(30_000)
            await browser.eval("outside = false")
            await click(300, 200)
            await wait(100)
        }
        await type()

        await give()
        expect(await keysOnce(0, holder, first, null)).toBe(0)
        await run(holder, "beside.swap('two').then(() => 1)")
        const second = await sessionOf("/cart?apart")
        expect(await keysOnce(1, holder, first, second)).toBe(1)

        await type()
        expect(await keys(first, second)).toBe("none")
        await run(holder, "beside.swap('three').then(() => 1)")
        expect(await keys(first, second)).toBe("none")
        expect(await browser.eval("document.activeElement === code")).toBe(true)
        await give()
        expect(await keysOnce(0, holder, first, second)).toBe(0)

        // A click in the very frame the new code is shown in: the browser may still give it to the cart that leaves.
        for (let on = 1, i = 0; i < 6; i++, on = 1 - on) {
            await type()
            expect(await keys(first, second)).toBe("none")
            await browser.eval("globalThis.outside = false")
            await run(holder, "beside.swap('more').then(() => 1)")
            await click(300, 200)
            await wait(300)
            // Or to the page around both, about once in forty (Windows, December 2026), where nothing of ours hears it.
            if (await browser.eval("outside")) {
                console.log(`the keys: click ${i} as new code came in went to the page around the cart`)
                await click(300, 200)
            }
            expect(await keysOnce(on, holder, first, second)).toBe(on)
        }

        // The first frame is on screen. Tab should skip its neighbour and leave the holder.
        for (const type of ["rawKeyDown", "keyUp"]) await browser.send("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 })
        await wait(250)
        expect(await run(second, "document.hasFocus()")).toBe(false)
        expect(await browser.eval("document.activeElement.id")).toBe("after")
    }, 60_000)
})
