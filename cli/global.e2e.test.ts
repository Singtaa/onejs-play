import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { spawn, spawnSync } from "node:child_process"
import { createServer, type Server } from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { BIN, PACKAGE } from "../build/command.mjs"
import { makeTemp } from "./temp.mjs"

/**
 * ojplay as people get it (Sai, 1 Oct 2026): `npm install -g ojplay`, from this
 * package packed the way npm publishes it, into a throwaway prefix with its
 * own HOME. Then `ojplay --help`, `ojplay add` in an empty folder (against a
 * stand-in site, with no login anywhere), and the hand-off to a cart's own
 * copy. What a unit test cannot see: the files list, the bin, and that the
 * dependencies a global install brings are enough to build.
 *
 * Needs the network once per run (npm fetches esbuild and the peers).
 */

const ROOT = path.resolve(import.meta.dirname, "..")
const OWN = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as { name: string, version: string, peerDependencies: Record<string, string> }
const work = makeTemp("ojplay-global-e2e-")
const prefix = path.join(work, "prefix")
/**
 * Where npm puts a global install's commands: prefix/bin, except on Windows,
 * where they are prefix itself and the command is a .cmd shim. Node spawns a
 * .cmd only through a shell, npm's own included.
 */
const WINDOWS = process.platform === "win32"
const binDir = WINDOWS ? prefix : path.join(prefix, "bin")
const bin = path.join(binDir, WINDOWS ? `${BIN}.cmd` : BIN)
const NPM = WINDOWS ? "npm.cmd" : "npm"
/** A path as a person types it there: that shell cuts an unquoted one at its first space. */
const typed = (file: string) => WINDOWS ? `"${file}"` : file
let server: Server
let origin = ""
let tarball = ""

/** The environment of someone at a terminal: their own HOME, the global bin on PATH, nothing npm set. */
function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
    const out: NodeJS.ProcessEnv = {}
    // Case-blind: Windows names are, and its runners set NPM_CONFIG_PREFIX,
    // which would win over the npm_config_prefix below.
    for (const [k, v] of Object.entries(process.env)) if (!k.toLowerCase().startsWith("npm_") && k !== "OJ_TOKEN" && k !== "OJ_SITE" && k !== "OJ_HOME") out[k] = v
    return {
        ...out,
        HOME: path.join(work, "home"),
        // The real cache, read-only in effect, so a run does not download the world.
        npm_config_cache: path.join(os.homedir(), ".npm"),
        npm_config_prefix: prefix,
        PATH: `${binDir}${path.delimiter}${process.env.PATH}`,
        GIT_CONFIG_GLOBAL: path.join(work, "gitconfig"),
        ...extra,
    }
}

function ojplay(args: string[], cwd: string, extra: Record<string, string> = {}): Promise<{ code: number, out: string }> {
    return new Promise((resolve) => {
        const child = spawn(typed(bin), args, { cwd, env: env(extra), shell: WINDOWS })
        let out = ""
        child.stdout.on("data", (d) => { out += d })
        child.stderr.on("data", (d) => { out += d })
        child.on("close", (code) => resolve({ code: code ?? 1, out }))
    })
}

const PORTAL = "a".repeat(40)

beforeAll(async () => {
    fs.mkdirSync(path.join(work, "home"), { recursive: true })
    fs.writeFileSync(path.join(work, "gitconfig"), "")
    const packed = spawnSync(NPM, ["pack", "--silent", "--pack-destination", typed(work)], { cwd: ROOT, encoding: "utf8", env: env(), shell: WINDOWS })
    expect(packed.status, packed.stderr).toBe(0)
    tarball = path.join(work, packed.stdout.trim().split("\n").pop()!)
    const installed = spawnSync(NPM, ["install", "-g", "--no-audit", "--no-fund", typed(tarball)], { cwd: work, encoding: "utf8", env: env(), shell: WINDOWS })
    expect(installed.status, installed.stderr).toBe(0)

    server = createServer((req, res) => {
        const send = (status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)) }
        if (req.headers.authorization !== undefined) return send(400, { error: "nobody should be signed in here" })
        if (req.url === "/api/carts/@singtaa/portal/pin") return send(200, { address: "@singtaa/portal", version: null, commit: PORTAL, builtAt: Date.UTC(2026, 9, 1, 9) / 1000 })
        if (req.url === "/api/carts/@singtaa/portal/kept/aaaaaaaaaaaa") {
            return send(200, {
                address: "@singtaa/portal", version: null, commit: PORTAL, builtAt: Date.UTC(2026, 9, 1, 9) / 1000, assets: {},
                files: [
                    { name: "oj.json", text: JSON.stringify({ schema: 1, name: "portal", entry: "main.tsx", controls: ["keyboard"] }) },
                    { name: "main.tsx", text: "import { mount, View } from \"oj\"\nglobalThis.said = \"the portal\"\nmount(<View />)\n" },
                ],
            })
        }
        send(404, { error: "No cart at that address." })
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const at = server.address()
    origin = `http://127.0.0.1:${typeof at === "object" && at !== null ? at.port : 0}`
}, 240_000)

afterAll(async () => {
    await new Promise<void>((resolve) => server?.close(() => resolve()) ?? resolve())
    fs.rmSync(work, { recursive: true, force: true })
})

/** What the prefix holds and where npm says its global prefix is, for when the command is not where expected. */
function whereNpmPutIt(): string {
    const list = (dir: string, depth: number): string[] => !fs.existsSync(dir) ? [`${dir} (missing)`]
        : fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.name === "node_modules" ? [path.join(dir, e.name)]
            : e.isDirectory() && depth > 0 ? list(path.join(dir, e.name), depth - 1) : [path.join(dir, e.name)])
    const said = spawnSync(NPM, ["prefix", "-g"], { cwd: work, encoding: "utf8", env: env(), shell: WINDOWS })
    return `${bin} is missing. npm prefix -g: ${said.stdout.trim()} ${said.stderr.trim()}\n${list(prefix, 1).join("\n")}`
}

describe(`npm install -g ${PACKAGE}`, () => {
    it("puts one command on the PATH, ojplay, and no oj", () => {
        expect(fs.existsSync(bin), whereNpmPutIt()).toBe(true)
        expect(fs.existsSync(path.join(binDir, WINDOWS ? "oj.cmd" : "oj"))).toBe(false)
    })

    it("answers --help with its own name, version and the hand-off line", async () => {
        const help = await ojplay(["--help"], work)
        expect(help.code).toBe(0)
        expect(help.out).toContain(`usage: ${BIN} <command> [options]`)
        expect(help.out).toContain("add <@handle/name>")
        expect(help.out).toContain(`Inside a cart with its own ${PACKAGE} in node_modules, ${BIN} runs that copy, so the version matches the cart.`)
        expect(help.out).toContain(`${BIN} ${OWN.version}`)
    })

    it("starts a cart in an empty folder with ojplay add, no account, and builds it", async () => {
        const folder = path.join(work, "my-portal")
        fs.mkdirSync(folder)
        const added = await ojplay(["add", "@singtaa/portal"], folder, { OJ_SITE: origin })
        expect(added.out.trim().split("\n")).toEqual([
            `[${BIN}] Started a cart here that runs @singtaa/portal (1 Oct): index.tsx imports it, oj.json lists it.`,
            `[${BIN}] Next: ${BIN} run`,
        ])
        expect(added.code).toBe(0)
        const built = await ojplay(["build"], folder, { OJ_SITE: origin })
        expect(built.code, built.out).toBe(0)
        expect(fs.readFileSync(path.join(folder, ".oj", "bundle.js"), "utf8")).toContain("the portal")
    }, 60_000)

    // A cart that updates ojplay alone keeps the onejs-react and onejs-unity it has, as long as
    // the peers here allow them. 0.22.0 allowed onejs-unity 0.11.3 and called what only 0.11.4 has.
    it("type-checks in a cart that has the oldest onejs-react and onejs-unity it says it takes", async () => {
        const made = await ojplay(["new", "oldest-peers"], work)
        expect(made.code, made.out).toBe(0)
        const cart = path.join(work, "oldest-peers")
        const file = path.join(cart, "package.json")
        const pkg = JSON.parse(fs.readFileSync(file, "utf8")) as { devDependencies: Record<string, string> }
        const oldest = Object.entries(OWN.peerDependencies).filter(([name]) => name.startsWith("onejs-"))
            .map(([name, range]) => [name, /^>=(\d+\.\d+\.\d+)$/.exec(range)?.[1] ?? `no lowest version in ${range}`] as const)
        expect(oldest.map(([name]) => name).sort()).toEqual(["onejs-react", "onejs-unity"])
        for (const [name, version] of oldest) pkg.devDependencies[name] = version
        pkg.devDependencies[PACKAGE] = `file:${tarball.split(path.sep).join("/")}`
        fs.writeFileSync(file, JSON.stringify(pkg, null, 4))
        const installed = spawnSync(NPM, ["install", "--no-audit", "--no-fund"], { cwd: cart, encoding: "utf8", env: env(), shell: WINDOWS })
        expect(installed.status, installed.stderr).toBe(0)
        for (const [name, version] of oldest) {
            expect(JSON.parse(fs.readFileSync(path.join(cart, "node_modules", name, "package.json"), "utf8")).version).toBe(version)
        }
        const checked = await ojplay(["typecheck"], cart)
        expect(checked.code, checked.out).toBe(0)
    }, 180_000)

    // The other way round: the versions a cart had the day it was made, in its lock, and npm
    // choosing what else has to move when its owner updates ojplay and nothing else.
    it("type-checks and builds in a cart made with 0.21.2 whose owner updates ojplay alone", async () => {
        const cart = path.join(work, "made-with-0212")
        fs.mkdirSync(cart)
        const npm = (...args: string[]) => {
            const r = spawnSync(NPM, [...args, "--no-audit", "--no-fund"], { cwd: cart, encoding: "utf8", env: env(), shell: WINDOWS })
            expect(r.status, `npm ${args.join(" ")}\n${r.stderr}`).toBe(0)
        }
        const has = (name: string) => JSON.parse(fs.readFileSync(path.join(cart, "node_modules", name, "package.json"), "utf8")).version as string
        npm("install", "--prefix", typed(path.join(work, "old")), "ojplay@0.21.2")
        const made = spawnSync(process.execPath, [path.join(work, "old", "node_modules", "ojplay", "cli", "oj.mjs"), "new", "game"], { cwd: cart, encoding: "utf8", env: env() })
        expect(made.status, made.stderr).toBe(0)
        for (const file of fs.readdirSync(path.join(cart, "game"))) fs.renameSync(path.join(cart, "game", file), path.join(cart, file))
        npm("install", "--save-dev", "onejs-react@0.4.8", "onejs-unity@0.11.3")
        expect([has(PACKAGE), has("onejs-react"), has("onejs-unity")]).toEqual(["0.21.2", "0.4.8", "0.11.3"])

        npm("install", "--save-dev", typed(tarball))
        expect(has(PACKAGE)).toBe(OWN.version)
        const checked = await ojplay(["typecheck"], cart)
        expect(checked.code, checked.out).toBe(0)
        const built = await ojplay(["build"], cart)
        expect(built.code, built.out).toBe(0)
    }, 240_000)

    // A program reads through a pipe or a socket, which holds 8 KB on a Mac and about 200 KB on Linux; a file takes everything at once.
    it("gives a program that reads it the whole help and a long error list, as a file gets them", async () => {
        const cart = path.join(work, "many-errors")
        fs.mkdirSync(cart)
        fs.writeFileSync(path.join(cart, "oj.json"), JSON.stringify({ schema: 1, name: "many errors", entry: "main.tsx" }))
        fs.writeFileSync(path.join(cart, "main.tsx"), Array.from({ length: 9000 }, (_, i) => `import "./not-here-${i}-${"x".repeat(60)}"`).join("\n"))
        for (const [args, least] of [[["--help"], 8192], [["build"], 300_000]] as const) {
            const read = await ojplay([...args], cart)
            const file = path.join(work, `${args[0]}.txt`)
            const fd = fs.openSync(file, "w")
            const written = spawnSync(typed(bin), [...args], { cwd: cart, env: env(), shell: WINDOWS, stdio: ["ignore", fd, fd] })
            fs.closeSync(fd)
            const whole = fs.readFileSync(file, "utf8")
            expect(whole.length, args[0]).toBeGreaterThan(least)
            expect([read.code, read.out.length], args[0]).toEqual([written.status, whole.length])
        }
    }, 120_000)

    // git starts ojplay by the path written into the clone's config and hook, and
    // here that path has a space in it (temp-with-space.ts).
    it("is started by git for a stored file and a push, from the folder it is installed in", async () => {
        const cart = path.join(work, "stored")
        const origin = path.join(work, "stored.git")
        fs.mkdirSync(cart)
        const git = (...args: string[]) => {
            const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: cart, encoding: "utf8", env: env() })
            expect(r.status, `git ${args.join(" ")}\n${r.stdout}${r.stderr}`).toBe(0)
            return r.stdout.trim()
        }
        git("init", "-q", "--bare", origin)
        git("init", "-q", "-b", "main")
        git("remote", "add", "origin", origin)
        const made = await ojplay(["init"], cart)
        expect(made.code, made.out).toBe(0)
        expect(git("config", "filter.oj.process")).toContain(work.split(path.sep).pop()!)
        fs.mkdirSync(path.join(cart, "assets"), { recursive: true })
        fs.writeFileSync(path.join(cart, "assets", "dot.png"), Buffer.from("89504e470d0a1a0a", "hex"))
        // filter.oj.required: git refuses the file when it cannot start the filter.
        git("add", "assets/dot.png")
        git("commit", "-qm", "one")
        expect(fs.readFileSync(path.join(cart, git("rev-parse", "--git-path", "hooks/pre-push")), "utf8")).toContain(" pre-push ")
        git("push", "-q", "origin", "main")
        expect(git("ls-remote", "origin", "main")).toContain(git("rev-parse", "HEAD"))
    }, 60_000)

    it("hands off to the cart's own ojplay, from anywhere inside the cart", async () => {
        const cart = path.join(work, "pinned")
        const own = path.join(cart, "node_modules", ...PACKAGE.split("/"))
        fs.mkdirSync(path.join(own, "cli"), { recursive: true })
        fs.mkdirSync(path.join(cart, "hud"), { recursive: true })
        fs.writeFileSync(path.join(own, "package.json"), JSON.stringify({ name: PACKAGE, version: "0.9.0-pinned" }))
        fs.writeFileSync(path.join(own, "cli", "oj.mjs"), "console.log(`the cart's own ojplay: ${process.argv.slice(2).join(\" \")}`)\n")
        // Every copy since 0.10.0 reads its flags with args.mjs, which the hand-off asks first.
        fs.writeFileSync(path.join(own, "cli", "args.mjs"), "export function parse(argv) { return { flags: {} } }\n")
        const ran = await ojplay(["build", "--for", "1"], path.join(cart, "hud"))
        expect(ran.out.trim()).toBe("the cart's own ojplay: build --for 1")
        expect(ran.code).toBe(0)
    })
})
