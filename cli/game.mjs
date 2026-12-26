/**
 * A game folder as the site sees it: the source tree, the manifest, the entry,
 * and a build of it with the same builder the site runs on publish.
 */
import fs from "node:fs"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { buildGame, formatBuildErrors, cartKey, cartLabel, cartPins } from "../build/game.mjs"
import { BIN, COMMAND, INSTALL, PACKAGE } from "../build/command.mjs"
import { CART_COMPILER_OPTIONS } from "../build/cart-types.mjs"
import { writeHostTypes } from "./init.mjs"
import { assetNames } from "./assets.mjs"

/**
 * What the site builds. The same set as ALLOWED in the site's limits.
 *
 * Two copies, because a published npm package cannot import the Worker's
 * source. PlaySite's own test imports THIS one and compares, so the drift is
 * caught where both are reachable rather than by a game that builds from a
 * clone and is refused on publish.
 */
export const SOURCE = /\.(tsx?|jsx?|json|uss|css|sl|txt|md|svg|html)$/i

/** The file a game builds from when its manifest does not say. */
const INDEX = /^index\.(tsx?|jsx?)$/i

/**
 * Reads the tree the site would build: every source file under the root,
 * names relative with forward slashes. Dot-led entries are skipped because
 * the site's name rule refuses them anyway, and it keeps a local `.oj/`
 * output folder and `.git` out of the upload; node_modules is refused by
 * the site outright.
 */
export function readTree(root) {
    const files = []
    const walk = (dir, prefix) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
            if (entry.name.startsWith(".") || entry.name === "node_modules") continue
            const rel = prefix + entry.name
            if (entry.isDirectory()) walk(path.join(dir, entry.name), rel + "/")
            else if (entry.isFile() && SOURCE.test(entry.name)) {
                files.push({ name: rel, text: fs.readFileSync(path.join(dir, entry.name), "utf8") })
            }
        }
    }
    walk(root, "")
    return files
}

export function manifestOf(files) {
    const file = files.find((f) => f.name.toLowerCase() === "oj.json")
    if (file === undefined) return {}
    try {
        const parsed = JSON.parse(file.text)
        return typeof parsed === "object" && parsed !== null ? parsed : {}
    } catch (error) {
        throw new Error(`oj.json is not valid JSON: ${error.message}`, { cause: error })
    }
}

/** The file to build from: the manifest's `entry`, else the index. Refuses a manifest that names a missing file, as the site does. */
export function entryOf(files, manifest) {
    const declared = manifest.entry
    if (typeof declared === "string" && declared !== "") {
        if (!files.some((f) => f.name === declared)) throw new Error(`oj.json names entry ${declared}, which is not in the tree`)
        return declared
    }
    const index = files.find((f) => INDEX.test(f.name))
    if (index === undefined) throw new Error("A cart needs an index.tsx (or index.ts / index.js) to start from, or an entry in oj.json.")
    return index.name
}

/**
 * The carts this one uses, read from `.oj/carts/<key>/`, where `ojplay add`
 * fetches each one's kept build (PlaySite docs/carts.md §3), following each
 * one's own dependencies. The shape `buildGame` takes as `carts`. Refuses a
 * cart not fetched and a chain that comes back to a cart already on it, each
 * saying what to do; an entry that is not a cart pin is skipped (cartPins),
 * and refused with its sentence only if something imports it.
 */
export function readUsedCarts(root, manifest) {
    const carts = {}
    const visit = (deps, chain) => {
        const uses = {}
        const { pins, skipped } = cartPins(deps)
        for (const [address, pin] of pins) {
            const key = cartKey(address, pin)
            uses[address.toLowerCase()] = key
            if (chain.includes(key)) {
                throw new Error(`${[...chain.slice(chain.indexOf(key)), key].map(cartLabel).join(", which uses ").replace(", which uses ", " uses ")}: a cart cannot end up using itself.`)
            }
            if (key in carts) continue
            const dir = path.join(root, ".oj", "carts", ...key.split("/"))
            if (!fs.existsSync(dir)) {
                throw new Error(`${cartLabel(key)} is not in .oj/carts. Fetch it with: ${COMMAND} add`)
            }
            const files = readTree(dir)
            const own = manifestOf(files)
            carts[key] = { exports: typeof own.exports === "string" ? own.exports : null, entry: typeof own.entry === "string" ? own.entry : null, uses: {}, files }
            const inner = visit(own.dependencies, [...chain, key])
            carts[key].uses = inner.uses
            carts[key].skipped = inner.skipped
        }
        return { uses, skipped }
    }
    const top = visit(manifest.dependencies, [])
    return { uses: top.uses, skipped: top.skipped, carts }
}

/**
 * esbuild, a dependency of this package since it became a command people
 * install once (npm install -g ojplay), failing with a sentence rather than a
 * module-not-found stack if an install lost it.
 */
async function loadEsbuild() {
    try {
        return await import("esbuild")
    } catch (error) {
        throw new Error(`esbuild is missing beside ${PACKAGE}. Install it again: ${INSTALL}, or npm install in the cart.`, { cause: error })
    }
}

/**
 * Builds the game at `root`. Resolves to `{ code, warnings, entry, files }`;
 * rejects with an Error whose `lines` are `file:line:column: text`.
 */
export async function build(root, options = {}) {
    const files = readTree(root)
    const manifest = manifestOf(files)
    const entry = options.entry ?? entryOf(files, manifest)
    const esbuild = await loadEsbuild()
    // The tailwind plugin announces every generation on stdout. That is a
    // line per build in a watch loop, saying nothing a person acts on, and
    // the plugin ships from onejs-unity without a switch for it.
    const log = console.log
    console.log = (...args) => { if (!String(args[0]).startsWith("[tailwind-uss]")) log(...args) }
    try {
        // The native binary judges absWorkingDir by the host's rules, so "/"
        // (which the wasm build and every POSIX host accept, and which is what
        // buildGame defaults to) is refused on Windows and the build dies
        // before a plugin runs. The tree is virtual, so any absolute path will
        // do: the filesystem root is absolute everywhere Node runs.
        const result = await buildGame(esbuild, files, entry, {
            workingDir: path.parse(process.cwd()).root || "/",
            carts: readUsedCarts(root, manifest),
            assetNames: assetNames(root),
            keepNames: options.keepNames === true,
        })
        // Entries that are not a cart pin are skipped; say so, as a push does.
        const warnings = [...result.warnings, ...cartPins(manifest.dependencies).problems]
        return { ...result, warnings, entry, files, manifest }
    } catch (error) {
        const lines = formatBuildErrors(error)
        throw Object.assign(new Error(lines.join("\n"), { cause: error }), { lines })
    } finally {
        console.log = log
    }
}

/**
 * What `ojplay typecheck` says, once, about a cart that names `CS`: Unity's C#
 * API is the one door from a cart to its host, allowed, and it means the cart
 * runs only where C# is (Sai, 14 Oct 2026; Specs/ROOT_CARTS.md §10 in the
 * OneJS container).
 */
export const NAMES_CS = `This cart names CS, Unity's C# API, so it runs only on a Unity host: play.onejs.com's container or a Unity project.`

/** The first of the cart's own source files that names `CS.` in code, or null. */
export function namesCS(files) {
    for (const file of files) {
        if (!/\.(tsx?|jsx?)$/i.test(file.name)) continue
        const code = file.text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "")
        if (/(^|[^\w.$])CS\./.test(code)) return file.name
    }
    return null
}

/**
 * TypeScript's own tsc in the game's install, run by this Node and not
 * through .bin: Windows starts tsc.cmd only through a shell, which cuts a
 * folder's name at its first space.
 */
function tscProgram(root) {
    const home = path.join(root, "node_modules", "typescript")
    try {
        return path.join(home, JSON.parse(fs.readFileSync(path.join(home, "package.json"), "utf8")).bin.tsc)
    } catch {
        throw new Error(`typescript is not installed here. Run ${COMMAND} init, then npm install.`)
    }
}

/** `tsc --noEmit` from the game's own install, with its output passed through. Returns the exit code. */
export function typecheck(root, { quiet = false } = {}) {
    const program = tscProgram(root)
    const tsc = (...args) => spawnSync(process.execPath, [program, ...args], { cwd: root, stdio: quiet ? "ignore" : "inherit" }).status ?? 1
    // A OneJS app in a Unity project (ojplay init --unity) declares its globals in
    // types/global.d.ts and checks by its own tsconfig, as every OneJS app does.
    if (fs.existsSync(path.join(root, "types", "global.d.ts"))) {
        return tsc("--noEmit")
    }
    // A cart: its own tsconfig for paths and types, overridden by the editor's rules,
    // so an older clone's strict, DOM-typed tsconfig checks the way the editor does.
    writeHostTypes(root)
    const config = path.join(root, ".oj", "tsconfig.json")
    const extended = fs.existsSync(path.join(root, "tsconfig.json"))
        ? { extends: "../tsconfig.json" }
        : { include: ["../**/*"], exclude: ["../node_modules", "../.oj", "../server", "../tools"] }
    fs.writeFileSync(config, JSON.stringify({
        ...extended,
        compilerOptions: { ...CART_COMPILER_OPTIONS, lib: [...CART_COMPILER_OPTIONS.lib], noEmit: true },
        files: ["host.d.ts"],
    }, null, 4) + "\n")
    const code = tsc("-p", config)
    const host = namesCS(readTree(root))
    if (host !== null && !quiet) console.error(`[${BIN}] ${NAMES_CS} (${host})`)
    return code
}
