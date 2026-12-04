import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createServer, type Server } from "node:http"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { forkCart, forkRoute } from "./fork.mjs"
import { COMMAND } from "../build/command.mjs"
import { makeTemp } from "./temp.mjs"

/**
 * `ojplay fork`: the site makes the copy and the CLI clones it. The site is a
 * stand-in for the two fork routes; the copy's remote is a bare repository
 * holding the source's commit, so git really clones. An agent reads what
 * this says literally, so the lines are asserted whole.
 */

const TOKEN = "oja_" + "c".repeat(32)
const SID = "abcdefabcdef"
const COPY = "copycopycopy"
let dir = ""
let server: Server
let site = ""
const asked: Array<{ url: string, body: any, auth?: string }> = []

const git = (cwd: string, ...args: string[]) => spawnSync("git", args, { cwd, encoding: "utf8" })
const bare = () => path.join(dir, "c", `${COPY}.git`)

beforeEach(async () => {
    dir = makeTemp("oj-fork-")
    asked.length = 0
    fs.writeFileSync(path.join(dir, "gitconfig"), "[user]\n\tname = Tester\n\temail = tester@example.test\n")
    const work = path.join(dir, "work")
    fs.mkdirSync(work)
    git(work, "init", "-q", "-b", "main")
    fs.writeFileSync(path.join(work, "index.tsx"), "export {}\n")
    git(work, "add", "-A")
    git(work, "commit", "-qm", "The source's first commit")
    git(dir, "clone", "-q", "--bare", work, bare())
    server = createServer(async (req, res) => {
        let text = ""
        for await (const c of req) text += c
        const send = (status: number, value: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)) }
        const body = text === "" ? {} : JSON.parse(text)
        asked.push({ url: req.url!, body, auth: req.headers.authorization })
        if (req.method !== "POST") return send(405, { error: "POST" })
        if (req.url !== "/api/carts/@owner/pop/fork" && req.url !== `/api/games/${SID}/fork`) return send(404, { error: "No such cart." })
        if (body.name === undefined) return send(409, { error: "You already have a cart called \"Pop\". Fork it under another name, such as \"Pop 2\".", name: "Pop", suggestion: "Pop 2" })
        const slug = String(body.name).toLowerCase().replace(/[^a-z0-9]+/g, "-")
        send(200, { sid: COPY, url: `/@me/${slug}`, clone: pathToFileURL(bare()).href, forkedFrom: { sid: SID, name: "Pop", author: "owner", path: "/@owner/pop", address: `${site}/@owner/pop` } })
    })
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
    site = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    vi.stubEnv("OJ_SITE", site)
    vi.stubEnv("OJ_HOME", path.join(dir, "home"))
    vi.stubEnv("HOME", dir)
    vi.stubEnv("GIT_CONFIG_GLOBAL", path.join(dir, "gitconfig"))
    vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1")
    vi.stubEnv("GIT_TERMINAL_PROMPT", "0")
    vi.stubEnv("OJ_TOKEN", TOKEN)
})

afterEach(() => {
    server.close()
    vi.unstubAllEnvs()
    fs.rmSync(dir, { recursive: true, force: true })
})

async function fork(what: string, name = "") {
    const said: string[] = []
    const code = await forkCart(dir, what, name, { say: (l: string) => said.push(l) })
    return { code, said }
}

describe("forkRoute", () => {
    it("takes what clone takes, on the site OJ_SITE names unless a URL names another", () => {
        expect(forkRoute("@owner/pop")).toBe(`${site}/api/carts/@owner/pop/fork`)
        expect(forkRoute("https://play.onejs.com/@owner/pop/edit")).toBe("https://play.onejs.com/api/carts/@owner/pop/fork")
        expect(forkRoute(SID)).toBe(`${site}/api/games/${SID}/fork`)
        expect(forkRoute(`https://play.onejs.com/c/${SID}.git`)).toBe(`https://play.onejs.com/api/games/${SID}/fork`)
        expect(forkRoute("pop")).toBeNull()
    })
})

describe("ojplay fork", () => {
    it("asks the site for the copy with the login, clones it with the source's history, and says where", async () => {
        const { code, said } = await fork("@owner/pop", "Mine")
        expect(code).toBe(0)
        expect(asked).toEqual([{ url: "/api/carts/@owner/pop/fork", body: { name: "Mine" }, auth: `Bearer ${TOKEN}` }])
        const into = path.join(dir, "mine")
        expect(git(into, "log", "--format=%s").stdout.trim()).toBe("The source's first commit")
        expect(said[0]).toBe(`forked ${site}/@owner/pop as ${site}/@me/mine; its history starts from the source's, and its page credits it`)
        expect(said.at(-1)).toBe(`cloned into ${into}; change it, commit, and ${COMMAND} push puts it live at ${site}/@me/mine`)
    })

    it("asks for a Private copy with --private, and only then", async () => {
        const said: string[] = []
        expect(await forkCart(dir, "@owner/pop", "Hidden", { say: (l: string) => said.push(l), private: true })).toBe(0)
        expect(asked[0]!.body).toEqual({ name: "Hidden", private: true })
    })

    it("says in plain words when the name is taken, and the command that uses the next free one", async () => {
        const { code, said } = await fork(SID)
        expect(code).toBe(1)
        expect(said).toEqual([`You already have a cart called "Pop". Fork it under another name, such as "Pop 2". Run: ${COMMAND} fork ${SID} "Pop 2"`])
        expect(fs.readdirSync(dir).sort()).toEqual(["c", "gitconfig", "work"])
    })

    it("passes on what the site refuses, and needs a login before asking at all", async () => {
        expect((await fork("@owner/nothing", "X")).said).toEqual(["could not fork @owner/nothing: No such cart."])
        vi.stubEnv("OJ_TOKEN", "")
        const { code, said } = await fork("@owner/pop", "X")
        expect(code).toBe(1)
        expect(said).toEqual([`forking makes a cart on your account, which needs a login: ${COMMAND} login, or set OJ_TOKEN`])
        expect(asked.length).toBe(1)
    })

    it("refuses what is not a cart, and a folder already in use, without cloning over it", async () => {
        expect((await fork("pop", "X")).said).toEqual([`${COMMAND} fork takes a cart's @handle/name, its sid or its URL, not "pop"`])
        fs.mkdirSync(path.join(dir, "mine"))
        fs.writeFileSync(path.join(dir, "mine", "keep.txt"), "mine")
        const { code, said } = await fork("@owner/pop", "Mine")
        expect(code).toBe(1)
        expect(said.at(-1)).toBe(`the fork is on the site, but ${path.join(dir, "mine")} already has files in it: ${COMMAND} clone ${site}/@me/mine <another folder>`)
        expect(fs.readdirSync(path.join(dir, "mine"))).toEqual(["keep.txt"])
    })
})
