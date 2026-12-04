import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createServer, type Server } from "node:http"
import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { cartSettings, cartWord, settingsAsk } from "./settings.mjs"
import { COMMAND } from "../build/command.mjs"
import { makeTemp } from "./temp.mjs"

/**
 * `ojplay settings`: one of the account's carts made more private, and never
 * more public. The site is a stand-in for /api/me/carts and the settings
 * route that answers as the real one does. An agent reads what this says
 * literally, so the lines are asserted whole.
 */

const TOKEN = "oja_" + "d".repeat(32)
const POP = "popopopopopo"
const NOTES = "notesnotesno"
let dir = ""
let server: Server
let site = ""
let carts: Array<Record<string, unknown>> = []
let answer: { status: number, error: string } | null = null
const asked: Array<{ method: string, url: string, body: any, auth?: string }> = []

const row = (cart: string, name: string, visibility: string, repoPublic: boolean) => ({
    sid: cart, cart, name, url: `/@me/${name}`, address: `${site}/@me/${name}`, visibility, repoPublic,
    ref: { kind: "branch", name: "main" },
})

beforeEach(async () => {
    dir = makeTemp("oj-settings-")
    asked.length = 0
    answer = null
    server = createServer(async (req, res) => {
        let text = ""
        for await (const c of req) text += c
        const send = (status: number, value: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)) }
        const body = text === "" ? {} : JSON.parse(text)
        asked.push({ method: req.method!, url: req.url!, body, auth: req.headers.authorization })
        if (req.method === "GET" && req.url === "/api/me/carts") return send(200, { handle: "me", carts })
        const settings = /^\/api\/carts\/([a-z0-9]{12})\/settings$/.exec(req.url!)
        if (req.method !== "POST" || settings === null) return send(404, { error: "Not found." })
        const cart = carts.find((c) => c.cart === settings[1])
        if (cart === undefined) return send(404, { error: "No such cart, or it is not yours." })
        if (answer !== null) return send(answer.status, { error: answer.error })
        if (body.visibility) cart.visibility = body.visibility
        if (body.source === "private") cart.repoPublic = false
        send(200, { cart: cart.cart, address: cart.address, visibility: cart.visibility, repoPublic: cart.repoPublic })
    })
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
    site = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    carts = [row(POP, "pop", "public", true), row(NOTES, "notes", "private", false)]
    vi.stubEnv("OJ_SITE", site)
    vi.stubEnv("OJ_HOME", path.join(dir, "home"))
    vi.stubEnv("OJ_TOKEN", TOKEN)
})

afterEach(() => {
    server.close()
    vi.unstubAllEnvs()
    fs.rmSync(dir, { recursive: true, force: true })
})

async function settings(what: string, flags: Record<string, unknown> = {}) {
    const said: string[] = []
    const code = await cartSettings(dir, what, { say: (l: string) => said.push(l), ...flags })
    return { code, said }
}

const posts = () => asked.filter((a) => a.method === "POST")

describe("cartWord", () => {
    it("takes what clone takes: @handle/name, a sid, or either as a URL", () => {
        expect(cartWord("@Me/Pop")).toEqual({ address: "@me/pop" })
        expect(cartWord("https://play.onejs.com/@me/pop/edit")).toEqual({ address: "@me/pop" })
        expect(cartWord(POP)).toEqual({ sid: POP })
        expect(cartWord(`https://play.onejs.com/c/${POP}.git`)).toEqual({ sid: POP })
        expect(cartWord("pop")).toBeNull()
    })
})

describe("settingsAsk", () => {
    const pub = { address: "A", visibility: "public", repoPublic: true }
    it("sends only what changes, and nothing when the cart is that private already", () => {
        expect(settingsAsk(pub, { private: true }, "S")).toEqual({ body: { visibility: "private", source: "private" } })
        expect(settingsAsk({ ...pub, repoPublic: false }, { private: true }, "S")).toEqual({ body: { visibility: "private" } })
        expect(settingsAsk(pub, { sourcePrivate: true }, "S")).toEqual({ body: { source: "private" } })
        expect(settingsAsk({ ...pub, visibility: "unlisted" }, { unlisted: true }, "S")).toEqual({ already: "A is Unlisted, its source public" })
    })
})

describe("ojplay settings", () => {
    it("--private makes the cart Private and its source private, with the login, and says so", async () => {
        const { code, said } = await settings("@me/pop", { private: true })
        expect(code).toBe(0)
        expect(posts()).toEqual([{ method: "POST", url: `/api/carts/${POP}/settings`, body: { visibility: "private", source: "private" }, auth: `Bearer ${TOKEN}` }])
        expect(said).toEqual([`${site}/@me/pop is Private, its source private now`])
    })

    it("--unlisted takes a Public cart off the lists and leaves its source", async () => {
        const { code, said } = await settings(POP, { unlisted: true })
        expect(code).toBe(0)
        expect(posts().map((p) => p.body)).toEqual([{ visibility: "unlisted" }])
        expect(said).toEqual([`${site}/@me/pop is Unlisted, its source public now`])
    })

    it("--source-private closes only the source", async () => {
        const { code, said } = await settings(`${site}/@me/pop`, { sourcePrivate: true })
        expect(code).toBe(0)
        expect(posts().map((p) => p.body)).toEqual([{ source: "private" }])
        expect(said).toEqual([`${site}/@me/pop is Public, its source private now`])
    })

    it("refuses anything more public before asking the site, and says the owner does that in Settings", async () => {
        const owner = `Making a cart or its source more public is its owner's, signed in on the site: ${site}/c/${NOTES}/settings`
        expect(await settings("@me/notes", { unlisted: true })).toEqual({ code: 1, said: [`${site}/@me/notes is Private, its source private, and --unlisted would let more people play it. ${owner}`] })
        expect(await settings("@me/notes", { opening: "--public" })).toEqual({ code: 1, said: [`${COMMAND} settings only makes a cart more private, so --public is not one of its flags. ${owner}`] })
        expect(await settings("@me/notes", { opening: "--source-public" })).toEqual({ code: 1, said: [`${COMMAND} settings only makes a cart more private, so --source-public is not one of its flags. ${owner}`] })
        expect(posts()).toEqual([])
    })

    it("refuses a cart this account does not own, without asking to change it", async () => {
        const { code, said } = await settings("@someone/pop", { private: true })
        expect(code).toBe(1)
        expect(said).toEqual([`this account has no cart at @someone/pop: ${COMMAND} settings changes this account's own carts, and ${COMMAND} list shows them`])
        expect((await settings("aaaaaaaaaaaa", { private: true })).code).toBe(1)
        expect(posts()).toEqual([])
    })

    it("passes on what the site refuses", async () => {
        answer = { status: 403, error: "An agent login can make a cart more private (Unlisted or Private, or its source Private), and nothing else in its settings." }
        const { code, said } = await settings("@me/pop", { private: true })
        expect(code).toBe(1)
        expect(said).toEqual([`could not change ${site}/@me/pop: ${answer.error}`])
    })

    it("asks nothing when the cart is that private already, and says how it stands with no flag", async () => {
        expect(await settings("@me/notes", { private: true })).toEqual({ code: 0, said: [`${site}/@me/notes is Private, its source private already; nothing was changed`] })
        const { code, said } = await settings("@me/pop")
        expect(code).toBe(0)
        expect(said).toEqual([`${site}/@me/pop is Public, its source public. --private: only you can play it or see its code. --unlisted: anyone with the link can play it, and it is off the lists. --source-private: only you see its code. Making it more public is its owner's: ${site}/c/${POP}/settings`])
        expect(posts()).toEqual([])
    })

    it("changes this folder's cart when none is named, and needs a login before asking at all", async () => {
        spawnSync("git", ["init", "-q", dir])
        spawnSync("git", ["-C", dir, "remote", "add", "origin", `${site}/c/${POP}.git`])
        expect((await settings("", { unlisted: true })).code).toBe(0)
        expect(posts().map((p) => p.url)).toEqual([`/api/carts/${POP}/settings`])
        vi.stubEnv("OJ_TOKEN", "")
        asked.length = 0
        expect(await settings("@me/pop", { private: true })).toEqual({ code: 1, said: [`changing a cart's settings needs a login: ${COMMAND} login, or set OJ_TOKEN`] })
        expect(asked).toEqual([])
    })
})

describe("the command line", () => {
    const OJ = path.resolve(import.meta.dirname, "oj.mjs")
    // spawn, not spawnSync: the stand-in site answers on this process's event loop.
    const oj = (args: string[]) => new Promise<{ status: number | null, stderr: string }>((resolve) => {
        const child = spawn(process.execPath, [OJ, ...args, "--root", dir], {
            env: { ...process.env, OJ_SITE: site, OJ_TOKEN: TOKEN, OJ_HOME: path.join(dir, "home"), OJPLAY_NO_UPDATE_CHECK: "1", OJPLAY_HANDED_OFF: "1" },
        })
        let stderr = ""
        child.stderr.on("data", (d) => { stderr += d })
        child.on("close", (status) => resolve({ status, stderr }))
    })

    it("runs settings with its flags, and refuses --public there and the settings flags anywhere else", async () => {
        expect((await oj(["settings", "@me/pop", "--private"])).status).toBe(0)
        expect(posts().map((p) => p.body)).toEqual([{ visibility: "private", source: "private" }])
        const opened = await oj(["settings", "@me/pop", "--public"])
        expect(opened.status).toBe(1)
        expect(opened.stderr).toMatch(/settings only makes a cart more private, so --public is not one of its flags/)
        const push = await oj(["push", "--public"])
        expect(push.status).toBe(1)
        expect(push.stderr).toMatch(/--public is not a flag of push/)
        expect((await oj(["push", "--source-private"])).stderr).toMatch(/--source-private is a flag of .* settings, not of push/)
        expect(posts().length).toBe(1)
    })
})
