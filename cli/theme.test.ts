import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createHash } from "node:crypto"
import { createServer, type Server } from "node:http"
import { gzipSync } from "node:zlib"
import fs from "node:fs"
import path from "node:path"
import { makeTemp } from "./temp.mjs"
import { NEEDS_PERSON, addTheme, listThemes, logoutThemes, older, theme } from "./theme.mjs"
import { readPackage } from "./unitypackage.mjs"

/**
 * `ojplay theme` against a stand-in for onejs.com's store (Website
 * src/store/api.ts) and a Unity project made of files, with every home in a
 * temporary folder so nothing on this machine is touched.
 */

const TOKEN = "ojt_" + "a".repeat(32)
const INVOICE = "IN010100000001"
const guid = (n: number) => n.toString(16).padStart(32, "0")
const meta = (n: number) => `fileFormatVersion: 2\nguid: ${guid(n)}\n`

type Entry = { n: number | string, path: string, text?: string, type?: string }

/** A .unitypackage, as Tools/theme-pack in the main repo writes one. */
function pack(entries: Entry[]): Buffer {
    const file = (name: string, text: string) => {
        const bytes = Buffer.from(text), header = Buffer.alloc(512)
        header.write(name, 0); header.write(bytes.length.toString(8).padStart(11, "0") + "\0", 124); header.write("0", 156); header.write("ustar\0", 257)
        return [header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512)]
    }
    return gzipSync(Buffer.concat([...entries.flatMap((e) => {
        const id = typeof e.n === "number" ? guid(e.n) : e.n
        return [...(e.text === undefined ? [] : file(`${id}/asset`, e.text)), ...file(`${id}/asset.meta`, `fileFormatVersion: 2\nguid: ${id}\n`), ...file(`${id}/pathname`, e.path)]
    }), Buffer.alloc(1024)]))
}

const HOME_PATH = "Assets/Singtaa/Premade/Themes/Kawaii"
const kawaii = (source = "export const kawaiiTheme = 1\n"): Entry[] => [
    { n: 1, path: HOME_PATH },
    { n: 2, path: `${HOME_PATH}/Kawaii.asset`, text: `MonoBehaviour:\n  m_Name: Kawaii\n  _namespace: singtaa\n  _slug: kawaii\n  _version: 1.0.0\n  _files:\n  - path: kawaiiTheme.ts\n    content: {fileID: 4900000, guid: ${guid(3)}, type: 3}\n  _objects: []\n` },
    { n: 3, path: `${HOME_PATH}/kawaiiTheme.ts.txt`, text: source },
    { n: 4, path: `${HOME_PATH}/Resources` },
    { n: 5, path: `${HOME_PATH}/Resources/button.png`, text: "art" },
]

/** The theme with its guide and demo, as Themes/forge/pack.py lays them out. */
const withDemo = (more: Entry[] = [], game = "game 1\n"): Entry[] => [
    ...kawaii(),
    { n: 20, path: `${HOME_PATH}/AGENTS.md`, text: "the guide" },
    { n: 21, path: `${HOME_PATH}/OFL.txt`, text: "the font licence" },
    { n: 22, path: `${HOME_PATH}/Resources/Singtaa.KawaiiTheme` },
    { n: 23, path: `${HOME_PATH}/Resources/Singtaa.KawaiiTheme/window.png`, text: "window" },
    { n: 30, path: `${HOME_PATH}/Demo~` },
    { n: 31, path: `${HOME_PATH}/Demo~/kawaii-demo` },
    { n: 32, path: `${HOME_PATH}/Demo~/kawaii-demo/index.tsx`, text: "in Unity\n" },
    { n: 33, path: `${HOME_PATH}/Demo~/kawaii-demo/game.ts`, text: game },
    { n: 34, path: `${HOME_PATH}/Demo~/assets` },
    { n: 35, path: `${HOME_PATH}/Demo~/assets/kawaii-demo` },
    { n: 36, path: `${HOME_PATH}/Demo~/assets/kawaii-demo/pop.wav`, text: "\0pop" },
    { n: 37, path: `${HOME_PATH}/Demo~/ojplay` },
    { n: 38, path: `${HOME_PATH}/Demo~/ojplay/index.tsx`, text: "on OJPlay\n" },
    { n: 39, path: `${HOME_PATH}/Demo~/ojplay/oj.json`, text: `{ "name": "kawaii demo" }\n` },
    { n: 40, path: `${HOME_PATH}/Demo~/ojplay/cover.jpg`, text: "\0cover" },
    ...more,
]

let server: Server
let site = ""
let dir = ""
let project = ""
let decision: "pending" | "allow" | "deny" | "gone"
let unlocked: boolean
let loginEnded: boolean
let bytes: Buffer
let sha256: string | undefined
let linkTo: string | undefined
let minimums: { onejs?: string, onejsUi?: string }
/** Which onejs-ui play.onejs.com says its engine has; undefined when it says nothing, as before the engine with 0.0.7. */
let engineUi: string | undefined
const seen: { path: string, auth?: string, body: any }[] = []

beforeEach(async () => {
    dir = makeTemp("oj-theme-")
    project = path.join(dir, "Game")
    write("ProjectSettings/ProjectVersion.txt", "m_EditorVersion: 6000.5.2f1\n")
    write("Assets/readme.txt", "")
    decision = "pending"; unlocked = false; loginEnded = false; bytes = pack(kawaii()); sha256 = undefined; linkTo = undefined; minimums = {}; engineUi = undefined; seen.length = 0
    server = createServer(async (req, res) => {
        let text = ""
        for await (const chunk of req) text += chunk
        seen.push({ path: req.url!, auth: req.headers.authorization, body: text ? JSON.parse(text) : undefined })
        const send = (status: number, value: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)) }
        const known = req.headers.authorization === `Bearer ${TOKEN}` && !loginEnded
        const ended = () => send(401, { error: "This login has ended.", why: "login" })
        const themes = [{ slug: "kawaii", name: "Kawaii", version: "1.0.0", ...minimums }, { slug: "pixel", name: "Pixel", version: "1.0.0" }]
        switch (req.url) {
            // play.onejs.com's, which the same stand-in answers.
            case "/api/version": return send(200, { commit: "0", runtime: "1.0.0", onejsUi: engineUi })
            case "/api/themes": return req.headers.authorization === undefined ? send(200, { themes }) : known ? send(200, { themes, handle: "mia", unlocked }) : ended()
            case "/api/themes/login": return send(200, { code: "WDJB-MJHT", url: `${site}/device?code=WDJB-MJHT`, poll: "secret-poll", expiresIn: 600 })
            case "/api/themes/login/poll":
                if (decision === "pending") return send(202, { status: "pending" })
                if (decision === "deny") return send(403, { error: "The person pressed Cancel on the link." })
                if (decision === "gone") return send(410, { error: "That link has expired." })
                loginEnded = false
                return send(200, { token: TOKEN, handle: "mia", expiresAt: 1 })
            case "/api/themes/logout": return known ? send(200, { ok: true }) : ended()
            case "/api/themes/login/invoice":
                if (JSON.parse(text).invoice !== INVOICE) return send(403, { error: "Unity does not know that invoice number.", why: "invoice" })
                loginEnded = false; unlocked = true
                return send(200, { token: TOKEN, expiresAt: 1 })
            case "/api/themes/kawaii/link":
                if (!known) return ended()
                if (!unlocked) return send(403, { error: "This account has not unlocked the themes yet.", why: "locked" })
                return send(200, { url: linkTo ?? `${site}/file`, version: "1.0.0", sha256: sha256 ?? createHash("sha256").update(bytes).digest("hex") })
            case "/file": res.writeHead(200); return res.end(bytes)
            case "/away": res.writeHead(302, { location: `${site}/file` }); return res.end()
        }
        send(404, { error: "no such page" })
    })
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
    site = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    vi.stubEnv("OJ_THEMES_SITE", site)
    vi.stubEnv("OJ_SITE", site)
    vi.stubEnv("OJ_HOME", path.join(dir, "home"))
    vi.stubEnv("OJ_TOKEN", "ojp_" + "c".repeat(32))
    // A cart login on this machine, which must never go to the themes' site.
    fs.mkdirSync(path.join(dir, "home"), { recursive: true })
    fs.writeFileSync(path.join(dir, "home", "token"), "oja_" + "b".repeat(32))
})

afterEach(() => {
    for (const { auth } of seen) expect([undefined, `Bearer ${TOKEN}`]).toContain(auth)
    server.close()
    vi.unstubAllEnvs()
    fs.rmSync(dir, { recursive: true, force: true })
})

function write(at: string, text: string) {
    const file = path.join(project, at)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
}
const read = (at: string) => fs.readFileSync(path.join(project, at), "utf8")
const has = (at: string) => fs.existsSync(path.join(project, at))
const app = (at = "Assets/Scenes/Main/App/~") => { write(`${at}/package.json`, "{}"); return at }

/** Runs `theme add`, answering its exit code and everything it printed. */
async function add(options: Record<string, unknown> = {}, slug: string | undefined = "kawaii") {
    const lines: string[] = [], keep = (line: string) => { lines.push(line) }
    const code = await addTheme(slug, { cwd: project, say: keep, print: keep, ...options })
    expect(lines.join("\n")).not.toContain(INVOICE)
    expect(lines.join("\n")).not.toContain("secret-poll")
    return { code, text: lines.join("\n") }
}

/** Logged in, so that the next `add` needs nothing from anybody. */
async function ready() {
    fs.writeFileSync(path.join(dir, "home", "themes.json"), JSON.stringify({ [site]: { token: TOKEN } }))
    unlocked = true
}

describe("theme add, the first time", () => {
    it("says what to ask the person and exits 4, then does it all with the invoice number", async () => {
        const at = app()
        const first = await add()
        expect(first.code).toBe(NEEDS_PERSON)
        expect(first.text).toContain("Ask the person for the invoice number")
        expect(first.text).toContain("wait for the answer")
        expect(first.text).not.toContain("--link")
        expect(first.text).toContain("--invoice <number>")
        expect(seen.map((s) => s.path)).toEqual(["/api/themes"])
        expect(has(HOME_PATH)).toBe(false)

        const done = await add({ invoice: INVOICE })
        expect(done.code).toBe(0)
        expect(read(`${HOME_PATH}/Resources/button.png`)).toBe("art")
        expect(read(`${HOME_PATH}/Resources/button.png.meta`)).toBe(meta(5))
        expect(read(`${HOME_PATH}.meta`)).toBe(meta(1))
        expect(read(`${at}/@packs/@singtaa/kawaii/kawaiiTheme.ts`)).toBe("export const kawaiiTheme = 1\n")
        expect(read(`${at}/@packs/@singtaa/kawaii/kawaii.d.ts`)).toContain("\n// Version: 1.0.0\n")
        expect(done.text).toContain('import "onejs:themes"')
        expect(done.text).toContain('<ThemeProvider theme="kawaii"><GameScreen fit>...</GameScreen></ThemeProvider>')
        expect(done.text).toContain("without GameScreen")
        expect(done.text).toContain("npm install onejs-ui")
    })

    it("sends the number once, names the computer, and never keeps the number", async () => {
        app()
        for (const options of [{ invoice: INVOICE }, { invoice: INVOICE }, {}]) expect((await add(options)).code).toBe(0)
        const logins = seen.filter((s) => s.path === "/api/themes/login/invoice")
        expect(logins).toHaveLength(1)
        expect(logins[0].body).toEqual({ invoice: INVOICE, device: expect.stringMatching(/ on /) })
        for (const file of fs.readdirSync(path.join(dir, "home"))) expect(fs.readFileSync(path.join(dir, "home", file), "utf8")).not.toContain(INVOICE)
    })

    it("stops with the site's own words on a wrong number, and keeps no login", async () => {
        app()
        await expect(add({ invoice: "IN999999999999" })).rejects.toThrow("does not know that invoice")
        expect(has(HOME_PATH)).toBe(false)
        expect((await add()).code).toBe(NEEDS_PERSON)
    })

    it("asks for the number again when the site has ended the login or the purchase no longer stands", async () => {
        app()
        await ready()
        loginEnded = true
        const over = await add()
        expect([over.code, over.text.includes("--invoice <number>")]).toEqual([NEEDS_PERSON, true])
        expect((await add({ invoice: INVOICE })).code).toBe(0)
        unlocked = false
        const locked = await add()
        expect([locked.code, locked.text.includes("--invoice <number>")]).toEqual([NEEDS_PERSON, true])
        expect(locked.text).toContain("has not unlocked")
        expect((await add({ invoice: INVOICE })).code).toBe(0)
    })

    it("with --link prints a link, the same one until Allow, and a new one once it is old", async () => {
        app()
        const link = `${site}/device?code=WDJB-MJHT`
        for (let i = 0; i < 2; i++) {
            const waiting = await add({ link: true })
            expect(waiting.code).toBe(NEEDS_PERSON)
            expect(waiting.text).toContain(link)
            expect(waiting.text).toContain("invoice number")
        }
        expect(seen.filter((s) => s.path === "/api/themes/login")).toHaveLength(1)
        decision = "gone"
        expect((await add({ link: true })).text).toContain(link)
        expect(seen.filter((s) => s.path === "/api/themes/login")).toHaveLength(2)
        decision = "allow"
        const locked = await add({ link: true })
        expect(locked.code).toBe(NEEDS_PERSON)
        expect(locked.text).toContain(`${site}/account`)
        unlocked = true
        expect((await add({ link: true })).code).toBe(0)
    })

    it("stops when the person pressed Cancel on the link", async () => {
        app()
        await add({ link: true })
        decision = "deny"
        await expect(add({ link: true })).rejects.toThrow("pressed Cancel")
    })

    it("keeps the login in the project's Library when home cannot be written", async () => {
        app()
        const blocked = path.join(dir, "blocked")
        fs.writeFileSync(blocked, "a file, so no folder can be made here")
        vi.stubEnv("OJ_HOME", blocked)
        expect((await add({ invoice: INVOICE })).code).toBe(0)
        expect((await add()).code).toBe(0)
        expect(read("Library/OneJS/themes.json")).toContain(TOKEN)
    })

    it("leaves the cart login as it was, and keeps its own in a file of its own", async () => {
        app()
        await add({ invoice: INVOICE })
        expect(fs.readFileSync(path.join(dir, "home", "token"), "utf8")).toBe("oja_" + "b".repeat(32))
        const file = path.join(dir, "home", "themes.json")
        expect(fs.readFileSync(file, "utf8")).toContain(TOKEN)
        if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600)
        await logoutThemes({ cwd: project, say: () => {} })
        expect(fs.readFileSync(file, "utf8")).not.toContain(TOKEN)
        expect(seen.at(-1)).toMatchObject({ path: "/api/themes/logout", auth: `Bearer ${TOKEN}` })
    })
})

describe("what is checked before anybody is asked for anything", () => {
    it("refuses outside a Unity project, an unknown theme, and a choice between apps", async () => {
        await expect(add({ cwd: dir })).rejects.toThrow("not a Unity project")
        await expect(add({}, "fancy")).rejects.toThrow("The themes are kawaii, pixel")
        app("Assets/One/~"); app("Assets/Two/~")
        await expect(add()).rejects.toThrow("--app Assets/Two")
        await expect(add({ app: "Assets/Three" })).rejects.toThrow("no OneJS app at Assets/Three")
        expect(seen.some((s) => s.path.startsWith("/api/themes/login"))).toBe(false)
    })

    it("takes the app it is told, or the one it is run in", async () => {
        const one = app("Assets/One/~"), two = app("Assets/Two/~")
        await ready()
        expect((await add({ app: "Assets/One" })).code).toBe(0)
        expect(has(`${one}/@packs/@singtaa/kawaii/kawaiiTheme.ts`)).toBe(true)
        expect(has(`${two}/@packs`)).toBe(false)
        expect((await add({ cwd: path.join(project, two) })).code).toBe(0)
        expect(has(`${two}/@packs/@singtaa/kawaii/kawaiiTheme.ts`)).toBe(true)
    })

    it("still puts the art in a project with no app or OneJS yet, and says what is missing", async () => {
        await ready()
        const done = await add()
        expect(done.code).toBe(0)
        expect(done.text).toContain("no OneJS yet")
        expect(done.text).toContain("no OneJS app yet")
        expect(has(`${HOME_PATH}/Kawaii.asset`)).toBe(true)
    })

    it("does not call OneJS missing when the manifest names it and Unity has not fetched it", async () => {
        app()
        write("Packages/manifest.json", JSON.stringify({ dependencies: { "com.singtaa.onejs": "https://github.com/Singtaa/OneJS.git" } }))
        await ready()
        const done = await add()
        expect(done.text).toContain("Unity has not fetched this project's OneJS yet")
        expect(done.text).not.toContain("no OneJS yet")
        expect(done.text).toContain("The theme draws onejs-ui's controls")
        expect(done.text).toContain("ScrollArea in place of ScrollView")
        expect(done.text).toContain("Packs list needs nothing")
        write("Packages/manifest.json", JSON.stringify({ dependencies: { "com.unity.ugui": "2.0.0" } }))
        expect((await add()).text).toContain("no OneJS yet")
    })

    it("names what is too old for the theme", async () => {
        const at = app()
        write("Packages/com.singtaa.onejs/package.json", JSON.stringify({ name: "com.singtaa.onejs", version: "3.9.22" }))
        write("Packages/com.singtaa.onejs/Editor/Templates/package.json.txt", "")
        write(`${at}/node_modules/onejs-ui/package.json`, JSON.stringify({ version: "0.0.6" }))
        minimums = { onejs: "3.10.0", onejsUi: "0.1.0" }
        await ready()
        const old = (await add()).text
        expect(old).toContain("npm install onejs-ui")
        expect(old).toContain("needs OneJS 3.10.0 or newer, and this project has 3.9.22")
        minimums = {}
        const fine = (await add()).text
        expect(fine).not.toContain("npm install onejs-ui")
        expect(fine).not.toContain("or newer")
        expect([older("3.9.22", "3.10.0"), older("3.10.0", "3.10.0"), older("4.0.0", "3.10.0"), older(null as any, "3.10.0")]).toEqual([true, false, false, false])
    })
})

describe("a project that already has the theme", () => {
    it("updates it where it is, also when it was moved", async () => {
        app()
        for (const e of kawaii("old\n")) {
            const at = e.path.replace(HOME_PATH, "Assets/Art/My Kawaii")
            if (e.text === undefined) { fs.mkdirSync(path.join(project, at), { recursive: true }) } else write(at, e.text)
            write(`${at}.meta`, meta(e.n as number))
        }
        await ready()
        expect((await add()).text).toContain("Assets/Art/My Kawaii (1 files updated)")
        expect(read("Assets/Art/My Kawaii/kawaiiTheme.ts.txt")).toBe("export const kawaiiTheme = 1\n")
        expect(has("Assets/Singtaa")).toBe(false)
    })

    it("updates the app's copy, and leaves one somebody changed", async () => {
        const at = app(), copy = `${at}/@packs/@singtaa/kawaii/kawaiiTheme.ts`
        await ready()
        await add()
        bytes = pack(kawaii("export const kawaiiTheme = 2\n"))
        await add()
        expect(read(copy)).toBe("export const kawaiiTheme = 2\n")
        write(copy, "mine\n")
        bytes = pack(kawaii("export const kawaiiTheme = 3\n"))
        expect((await add()).text).toContain("changes of your own")
        expect(read(copy)).toBe("mine\n")
        expect(read(`${HOME_PATH}/kawaiiTheme.ts.txt`)).toBe("export const kawaiiTheme = 3\n")
    })

    it("uses @cartridges in an app from before packs", async () => {
        const at = app()
        fs.mkdirSync(path.join(project, at, "@cartridges"))
        await ready()
        await add()
        expect(has(`${at}/@cartridges/@singtaa/kawaii/kawaiiTheme.ts`)).toBe(true)
        expect(has(`${at}/@packs`)).toBe(false)
    })

    it("changes nothing when another file is in the way", async () => {
        app()
        write(`${HOME_PATH}/Resources/button.png`, "theirs")
        write(`${HOME_PATH}/Resources/button.png.meta`, meta(99))
        await ready()
        await expect(add()).rejects.toThrow("Nothing was changed")
        expect(read(`${HOME_PATH}/Resources/button.png`)).toBe("theirs")
        expect(has(`${HOME_PATH}/Kawaii.asset`)).toBe(false)
    })
})

describe("the guide and the demo", () => {
    it("lands beside the theme with no .meta, is updated by a second run, and the guide is named last", async () => {
        const at = app()
        await ready()
        bytes = pack(withDemo())
        const first = await add()
        expect(read(`${HOME_PATH}/Demo~/kawaii-demo/game.ts`)).toBe("game 1\n")
        expect(has(`${HOME_PATH}/Demo~.meta`) || has(`${HOME_PATH}/Demo~/kawaii-demo/game.ts.meta`)).toBe(false)
        expect(has(`${HOME_PATH}/AGENTS.md.meta`)).toBe(true)
        expect(first.text.split("\n").at(-1)).toContain(`${HOME_PATH}/AGENTS.md`)
        expect(has(`${at}/kawaii-demo`)).toBe(false)
        // Unity's own import may have written these.
        write(`${HOME_PATH}/Demo~/kawaii-demo/game.ts.meta`, meta(99))
        bytes = pack(withDemo([], "game 2\n"))
        expect((await add()).code).toBe(0)
        expect(read(`${HOME_PATH}/Demo~/kawaii-demo/game.ts`)).toBe("game 2\n")
    })

    it("follows a theme that was moved", async () => {
        app()
        write("Assets/Art/My Kawaii/Kawaii.asset", "old")
        write("Assets/Art/My Kawaii/Kawaii.asset.meta", meta(2))
        write("Assets/Art/My Kawaii.meta", meta(1))
        await ready()
        bytes = pack(withDemo())
        const done = await add({ demo: true })
        expect(read("Assets/Art/My Kawaii/Demo~/kawaii-demo/game.ts")).toBe("game 1\n")
        expect(done.text).toContain("Assets/Art/My Kawaii/AGENTS.md")
        expect(has("Assets/Singtaa")).toBe(false)
    })

    it("goes in the app with --demo, and only the files nobody changed are updated", async () => {
        const at = app()
        await ready()
        bytes = pack(withDemo())
        const done = await add({ demo: true })
        expect(done.text).toContain('import "./kawaii-demo"')
        expect(done.text).not.toContain("<ThemeProvider")
        expect(read(`${at}/kawaii-demo/index.tsx`)).toBe("in Unity\n")
        expect(read(`${at}/assets/kawaii-demo/pop.wav`)).toBe("\0pop")
        expect(has(`${at}/oj.json`)).toBe(false)

        write(`${at}/kawaii-demo/index.tsx`, "mine\n")
        fs.rmSync(path.join(project, at, "assets/kawaii-demo/pop.wav"))
        // Without --demo too, or the next --demo would take the app's old copy for a changed one.
        bytes = pack(withDemo([], "game 2\n").map((e) => (e.n === 32 ? { ...e, text: "in Unity 2\n" } : e)))
        const again = await add()
        expect(read(`${at}/kawaii-demo/game.ts`)).toBe("game 2\n")
        expect(read(`${at}/kawaii-demo/index.tsx`)).toBe("mine\n")
        expect(again.text).toContain(`changes of your own: ${at}/kawaii-demo/index.tsx`)
        expect(has(`${at}/assets/kawaii-demo/pop.wav`)).toBe(false)
        await add({ demo: true })
        expect(has(`${at}/assets/kawaii-demo/pop.wav`)).toBe(true)
    })

    it("changes nothing when the theme has no demo", async () => {
        app()
        await ready()
        await expect(add({ demo: true })).rejects.toThrow("has no demo")
        expect(has(HOME_PATH)).toBe(false)
    })
})

describe("a theme in a cart", () => {
    let cart = ""
    const inCart = (at: string) => fs.readFileSync(path.join(cart, at), "utf8")
    const put = (at: string, text: string) => { fs.mkdirSync(path.dirname(path.join(cart, at)), { recursive: true }); fs.writeFileSync(path.join(cart, at), text) }
    beforeEach(() => { cart = path.join(dir, "cart"); fs.mkdirSync(cart) })

    it("puts the source at the root and the pictures in art, updates them, and leaves what somebody changed", async () => {
        put("oj.json", "{}")
        put("index.tsx", "mine\n")
        await ready()
        bytes = pack(withDemo())
        const done = await add({ cwd: cart })
        expect(done.code).toBe(0)
        expect(inCart("kawaiiTheme.ts")).toBe("export const kawaiiTheme = 1\n")
        expect(inCart("art/window.png")).toBe("window")
        expect(inCart("art/OFL.txt")).toBe("the font licence")
        expect(inCart("index.tsx")).toBe("mine\n")
        expect(fs.existsSync(path.join(cart, "game.ts")) || fs.existsSync(path.join(cart, "Assets"))).toBe(false)
        expect(done.text).toContain('import "./kawaiiTheme"')
        expect(done.text).toContain("setArtLoader")
        expect(done.text).toContain("<GameScreen fit>...</GameScreen></ThemeProvider>")
        expect(done.text).toContain("the site refuses the theme's files in public source")
        expect(done.text).toContain("turn on Scrambled in the cart's Settings: that is your choice")
        expect(done.text).not.toContain("npm install")
        expect(done.text.split("\n").at(-1)).toContain(".oj/themes/kawaii/AGENTS.md")
        expect(inCart(".oj/themes/kawaii/AGENTS.md")).toBe("the guide")
        expect(inCart(".gitignore")).toContain(".oj")

        put("art/window.png", "my window")
        // What git makes of it on Windows is no change of anybody's.
        put("kawaiiTheme.ts", "export const kawaiiTheme = 1\r\n")
        bytes = pack(withDemo().map((e) => (e.n === 3 ? { ...e, text: "export const kawaiiTheme = 2\n" } : e.n === 23 ? { ...e, text: "new window" } : e)))
        expect((await add({ cwd: cart })).text).toContain("changes of your own: art/window.png")
        expect(inCart("kawaiiTheme.ts")).toBe("export const kawaiiTheme = 2\n")
        expect(inCart("art/window.png")).toBe("my window")
    })

    it("makes the demo's whole cart in an empty folder, and updates it there", async () => {
        fs.mkdirSync(path.join(cart, ".git"))
        await ready()
        minimums = { onejsUi: "0.0.7" }
        engineUi = "0.0.7"
        bytes = pack(withDemo())
        const done = await add({ cwd: cart, demo: true })
        expect(done.text).toContain("run --headed")
        expect(done.text).toContain("the site refuses the theme's files in public source")
        expect(done.text).toContain("turn on Scrambled in the cart's Settings: that is your choice")
        expect(JSON.parse(inCart("package.json")).devDependencies).toMatchObject({ "onejs-ui": ">=0.0.7", ojplay: expect.any(String) })
        expect(inCart("index.tsx")).toBe("on OJPlay\n")
        expect(inCart("game.ts")).toBe("game 1\n")
        expect(inCart("files/pop.wav")).toBe("\0pop")
        expect(inCart("cover.jpg")).toBe("\0cover")
        expect(JSON.parse(inCart("oj.json")).name).toBe("kawaii demo")
        expect(JSON.parse(inCart("package.json")).name).toBe("kawaii-demo")
        put("index.tsx", "mine\n")
        bytes = pack(withDemo([], "game 2\n"))
        await add({ cwd: cart, demo: true })
        expect(inCart("game.ts")).toBe("game 2\n")
        expect(inCart("index.tsx")).toBe("mine\n")
    })

    it("refuses before anybody is asked for anything while the engine's onejs-ui is too old for the theme", async () => {
        minimums = { onejsUi: "0.0.7" }
        const refused = async (options: Record<string, unknown>) => {
            const before = fs.readdirSync(cart)
            await expect(add({ cwd: cart, ...options })).rejects.toThrow("OJPlay can't run Kawaii yet, so nothing was added")
            expect(fs.readdirSync(cart)).toEqual(before)
        }
        for (engineUi of [undefined, "0.0.6"]) await refused({ demo: true })
        put("oj.json", "{}")
        for (engineUi of [undefined, "0.0.6"]) await refused({})
        expect(new Set(seen.map((s) => s.path))).toEqual(new Set(["/api/themes", "/api/version"]))
        expect(fs.existsSync(path.join(dir, "home", "themes.json"))).toBe(false)

        for (engineUi of ["0.0.7", "0.1.0"]) expect((await add({ cwd: cart })).code).toBe(NEEDS_PERSON)
        // A Unity project has its own onejs-ui, from npm.
        engineUi = undefined; seen.length = 0
        expect((await add()).code).toBe(NEEDS_PERSON)
        expect(seen.some((s) => s.path === "/api/version")).toBe(false)
    })

    it("asks nobody for anything where it cannot go", async () => {
        await expect(add({ cwd: cart })).rejects.toThrow("not a Unity project or a cart")
        await expect(add({ cwd: cart, demo: true, app: "Assets/One" })).rejects.toThrow("--app names")
        put("oj.json", "{}")
        await expect(add({ cwd: cart, demo: true })).rejects.toThrow("in an empty folder")
        expect(seen).toHaveLength(0)
        await ready()
        bytes = pack(withDemo([{ n: 50, path: `${HOME_PATH}/Demo~/ojplay/.git/config`, text: "x" }]))
        await expect(add({ cwd: path.join(dir, "empty"), demo: true })).rejects.toThrow("no app or cart can have")
        expect(fs.existsSync(path.join(dir, "empty"))).toBe(false)
    })

    /** `parts` window pictures, and items, a face and signs the theme lists, some of which the code or the kit names. */
    const big = (parts: number, theme: object = { kitSigns: ["check"], keep: ["button.png"] }) => {
        const listed = ["item-sword", "item-turnipSeeds", "item-axe", "face-smith", "sign-check", "sign-coin", "sign-moon"]
        const names = [...listed, ...Array.from({ length: parts }, (_, i) => `part${i}`)]
        const lines = listed.map((name) => `    ${name.split("-")[1]}: "${name}.png",\n`).join("")
        return pack([
            ...withDemo([], `const names = ["sword", "turnip", "coin"]\n`).filter((e) => e.n !== 3 && e.n !== 23),
            { n: 3, path: `${HOME_PATH}/kawaiiTheme.ts.txt`, text: `items = {\n${lines}}\n` },
            { n: 60, path: `${HOME_PATH}/theme.json`, text: JSON.stringify(theme) },
            ...names.map((name, i) => ({ n: 100 + i, path: `${HOME_PATH}/Resources/Singtaa.KawaiiTheme/${name}.png`, text: name })),
        ])
    }
    const pictures = () => fs.readdirSync(path.join(cart, "art")).filter((name) => /^(item|face|sign)-/.test(name)).sort()

    it("leaves out the pictures nothing names when there are more than the site takes, and brings one once it is named", async () => {
        await ready()
        bytes = big(194)
        const done = await add({ cwd: cart, demo: true })
        expect(done.text).toContain("left out 3 pictures")
        expect(done.text).not.toContain("remove")
        expect(pictures()).toEqual(["item-sword.png", "item-turnipSeeds.png", "sign-check.png", "sign-coin.png"])
        // Only the source of an older version asks for it.
        expect(fs.existsSync(path.join(cart, "art/button.png"))).toBe(false)
        expect(inCart("kawaiiTheme.ts")).not.toContain("axe")
        expect(inCart("kawaiiTheme.ts")).toContain("turnipSeeds")
        put("shop.ts", `sell("axe")`)
        await add({ cwd: cart, demo: true })
        expect(pictures()).toContain("item-axe.png")
        expect(inCart("kawaiiTheme.ts")).toContain("axe")
    })

    it("leaves out none when they fit, keeps every sign when the theme does not say which are the kit's, and says when there are still too many", async () => {
        await ready()
        bytes = big(190)
        expect((await add({ cwd: cart, demo: true })).text).not.toContain("left out")
        expect(pictures()).toHaveLength(7)
        fs.rmSync(cart, { recursive: true })
        bytes = big(210, {})
        const over = await add({ cwd: cart, demo: true })
        expect(pictures()).toEqual(["item-sword.png", "item-turnipSeeds.png", "sign-check.png", "sign-coin.png", "sign-moon.png"])
        expect(over.text).toContain("now has 218 pictures and sounds, and the site takes 200: remove 18")
    })

    it("keeps the login in the cart's .oj when home cannot be written", async () => {
        put("oj.json", "{}")
        const blocked = path.join(dir, "blocked")
        fs.writeFileSync(blocked, "a file, so no folder can be made here")
        vi.stubEnv("OJ_HOME", blocked)
        expect((await add({ cwd: cart, invoice: INVOICE })).code).toBe(0)
        expect(inCart(".gitignore")).toContain(".oj")
        expect((await add({ cwd: cart })).code).toBe(0)
        expect(inCart(".oj/themes.json")).toContain(TOKEN)
    })
})

describe("a download that is not what it should be", () => {
    const refused = async (words: string) => {
        app()
        await ready()
        await expect(add()).rejects.toThrow(words)
        expect(fs.readdirSync(path.join(project, "Assets")).sort()).toEqual(["Scenes", "readme.txt"])
    }
    it("is refused when its contents are not the ones the site named", () => { sha256 = "0".repeat(64); return refused("damaged") })
    it("is refused from another site", () => { linkTo = "https://elsewhere.example/file"; return refused("somewhere else") })
    it("is refused through a redirect", () => { linkTo = `${site}/away`; return refused("the download stopped") })

    it.each(["../outside.txt", "Assets/../../outside.txt", "/etc/passwd", "C:/outside.txt", "Assets\\..\\outside.txt", "ProjectSettings/x.asset", "Assets//x", "Assets"])("is refused when it names %s", (at) => {
        expect(() => readPackage(pack([...kawaii(), { n: 9, path: at, text: "x" }]))).toThrow("outside Assets")
    })
    it("is refused when it is cut short, empty, or missing a part", () => {
        expect(() => readPackage(pack([]))).toThrow("holds nothing")
        expect(() => readPackage(bytes.subarray(0, 100))).toThrow()
        expect(() => readPackage(gzipSync(Buffer.concat([Buffer.from(guid(1) + "/pathname")], 512)))).toThrow("damaged")
    })
})

describe("the rest of the command", () => {
    it("lists the themes, logged in or not", async () => {
        const lines: string[] = [], keep = (l: string) => { lines.push(l) }
        expect(await listThemes({ cwd: project, say: keep, print: keep })).toBe(0)
        expect(lines[0]).toContain("kawaii")
        await ready()
        await add()
        await listThemes({ cwd: project, say: keep, print: keep })
        expect(lines.at(-1)).toContain("can get them all")
    })

    it("refuses what it does not know", async () => {
        await expect(theme(["install", "kawaii"], {})).rejects.toThrow("add <theme>, list or logout, not install")
        await expect(theme(["add", "kawaii", "pixel"], {})).rejects.toThrow("one theme at a time")
    })

    it("says so when the site is not there", async () => {
        server.close(); server.closeAllConnections()
        await expect(add()).rejects.toThrow("did not answer")
    })
})
