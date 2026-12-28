import http from "node:http"
import { describe, expect, it } from "vitest"
import { APART } from "../host/beside.mjs"
import { gameCsp } from "../host/csp.mjs"
import { serve } from "./local.mjs"
import { makeTemp } from "./temp.mjs"

const SITE = "https://play.onejs.com"
const directive = (csp: string, name: string) => csp.split("; ").find((d) => d.startsWith(`${name} `))!.split(" ").slice(1)

describe("the game origin's policy", () => {
    it("lets a game fetch the blob addresses it made, and nothing as data: or from elsewhere", () => {
        const connect = directive(gameCsp(SITE), "connect-src")
        expect(connect).toContain("blob:")
        expect(connect).not.toContain("data:")
        expect(connect).not.toContain("*")
    })

    it("adds the site's store and beacon where the site names them", () => {
        const csp = gameCsp(SITE, { store: "https://store.example", beacon: { script: "https://b.example", report: "https://r.example" } })
        expect(directive(csp, "connect-src")).toEqual(expect.arrayContaining(["https://r.example", "https://store.example"]))
        expect(directive(csp, "script-src")).toContain("https://b.example")
        expect(directive(csp, "frame-ancestors")).toEqual([SITE])
        expect(directive(gameCsp(SITE, { anywhere: true }), "frame-ancestors")).toEqual(["*"])
    })
})

describe("ojplay's local page", () => {
    // The page `ojplay run` and `ojplay test` open: refused what the site refuses
    // (cli/fixtures/csp/csp.playtest.mjs shows a browser keeping to it).
    it("carries the game origin's policy for the site it talks to", async () => {
        const root = makeTemp("ojplay-csp-")
        const server = await serve({ runtime: root, root, manifest: { name: "t" }, bundle: () => "", site: "https://site.example" })
        try {
            const page = await fetch(server.url)
            expect(page.headers.get("content-security-policy")).toBe(gameCsp("https://site.example"))
        } finally {
            server.close()
        }
    })
    // A page of its own around the cart, which goes on at the address it has without --watch (issue #31).
    it("puts a watched cart into a page at another port, under the name the browser came by", async () => {
        const root = makeTemp("ojplay-watch-")
        const server = await serve({ runtime: root, root, manifest: { name: "t" }, bundle: () => "/* the build */", site: "https://site.example", watching: true })
        // fetch does not send a Host header of ours, and "localhost" must reach a server on 127.0.0.1.
        const ask = (url: string, host = new URL(url).host) => new Promise<{ status: number, headers: http.IncomingHttpHeaders, text: string }>((ok, no) => {
            const { port, pathname, search } = new URL(url)
            http.get({ host: "127.0.0.1", port, path: pathname + search, headers: { host } }, async (res) => {
                let text = ""
                for await (const chunk of res) text += chunk
                ok({ status: res.statusCode!, headers: res.headers, text })
            }).on("error", no)
        })
        try {
            const cart = new URL(server.url).origin
            for (const name of ["127.0.0.1", "localhost"]) {
                const carts = cart.replace("127.0.0.1", name)
                const sent = await ask(server.url, new URL(carts).host)
                expect(sent.status).toBe(302)
                const around = new URL(sent.headers.location!)
                expect(around.hostname).toBe(name)
                expect(around.origin).not.toBe(carts)
                const page = await ask(sent.headers.location!, around.host)
                expect(page.headers).toMatchObject(APART)
                expect(page.text).toContain(`frame: "${carts}/cart"`)
                for (const [address, apart] of [["cart", false], ["cart?apart", true]] as const) {
                    const frame = await ask(server.url + address, new URL(carts).host)
                    expect(directive(frame.headers["content-security-policy"] as string, "frame-ancestors")).toEqual(["https://site.example", around.origin])
                    expect(Object.keys(APART).every((name) => name in frame.headers)).toBe(apart)
                }
                expect((await ask(around.origin + "/bundle.js")).text).toBe("/* the build */")
            }
        } finally {
            server.close()
        }
    })
    // What a navigate that times out reports: whether Chrome ever asked for the page.
    it("remembers when the page was first asked for", async () => {
        const root = makeTemp("ojplay-asked-")
        const server = await serve({ runtime: root, root, manifest: { name: "t" }, bundle: () => "" })
        try {
            expect(server.pageAskedAt()).toBe(null)
            await fetch(`${server.url}bundle.js`)
            expect(server.pageAskedAt()).toBe(null)
            const before = Date.now()
            await fetch(server.url)
            const first = server.pageAskedAt()
            expect(first).toBeGreaterThanOrEqual(before)
            await fetch(server.url)
            expect(server.pageAskedAt()).toBe(first)
        } finally {
            server.close()
        }
    })
})
