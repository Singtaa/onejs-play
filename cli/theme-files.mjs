/**
 * Where a theme's files go: its source and demo in an app, or a whole cart.
 * A file somebody changed is theirs and stays. In a Unity project what an
 * earlier run put there is known from the package's own copy; a cart has no
 * such copy, so .oj/themes/<slug>/files.json remembers it, beside the guide.
 */
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { assetNames, isAssetName, validPath } from "./assets.mjs"
import { readTree } from "./game.mjs"

/** Pictures and sounds the site takes in one cart. PlaySite src/limits.ts MAX_ASSETS. */
const MAX_ASSETS = 200
/** The guide to a theme and its demo, for a person or an agent. */
export const GUIDE = "AGENTS.md"
/** A picture a theme lists under its own name: every item, face and sign, and no part of a window. */
const LISTED = /^ +(\w+): "(sign|item|face)-\1\.png",\n/gm

/** Tells contents apart, whatever git made of a text's line endings. */
export function digest(bytes) {
    const plain = bytes.includes(0) ? bytes : Buffer.from(bytes.toString("latin1").replaceAll("\r\n", "\n"), "latin1")
    return createHash("sha256").update(plain).digest("hex")
}

/** Writes { to, bytes, was } under `root`, where `was` is the digest of what an earlier run put there. Answers those left alone, by `to`. */
export function putFiles(root, files) {
    const kept = []
    for (const { to, bytes, was } of files) {
        const target = path.join(root, ...to.split("/"))
        const had = fs.existsSync(target) ? digest(fs.readFileSync(target)) : null
        if (had !== null && had !== digest(bytes) && had !== was) { kept.push(to); continue }
        fs.mkdirSync(path.dirname(target), { recursive: true })
        fs.writeFileSync(target, bytes)
    }
    return kept
}

/** The package's files in one folder of the theme, as { to, guid, bytes }, each at its place under `to`. */
function under(assets, pack, folder, to) {
    const from = `${path.posix.dirname(pack.asset)}/${folder}/`
    return assets.filter((a) => a.bytes !== null && a.path.startsWith(from)).map((a) => {
        const name = to + a.path.slice(from.length)
        if (!validPath(name)) throw new Error(`the package has a file no app or cart can have: ${a.path}`)
        return { to: name, guid: a.guid, bytes: a.bytes }
    })
}

const demoCode = (assets, pack) => under(assets, pack, `Demo~/${pack.slug}-demo`, "")

export const hasDemo = (assets, pack) => demoCode(assets, pack).length > 0

/** The demo as an app has it: <slug>-demo with the code, and its pictures and sounds in the app's assets. */
export function demoInApp(assets, pack) {
    const name = `${pack.slug}-demo`
    return [...under(assets, pack, `Demo~/${name}`, `${name}/`), ...under(assets, pack, `Demo~/assets/${name}`, `assets/${name}/`)]
}

/** The items, faces and signs that neither the code nor the kit names. The kit's own signs are in theme.json; without them every sign stays. */
function unnamed(theme, code, kitSigns) {
    const names = (word) => new RegExp(`\\b${word}\\b`).test(code)
    const used = (name, sort) => {
        if (sort === "sign") return kitSigns === undefined || kitSigns.includes(name) || names("ICONS") || new RegExp(`["'\`]${name}["'\`]`).test(code)
        // turnipSeeds may be put together from turnip.
        return /\bart\W*items\b/.test(code) || names(name) || names(/^[a-z0-9]+/.exec(name)?.[0] ?? name)
    }
    return [...theme.matchAll(LISTED)].filter(([, name, sort]) => !used(name, sort)).map(([, name, sort]) => `art/${sort}-${name}.png`)
}

/**
 * The theme as a cart has it: its source beside index.tsx and its pictures in
 * art/. With `demo`, the demo's code at the root, what differs on OJPlay over
 * it, and its pictures and sounds in files/. When that is more than the site
 * takes, the pictures nothing names stay out. Answers { files, left, count }.
 */
export function filesForCart(root, assets, pack, { demo }) {
    const files = new Map()
    const take = (list) => { for (const file of list) files.set(file.to, file.bytes) }
    if (demo) {
        take(demoCode(assets, pack))
        take(under(assets, pack, "Demo~/ojplay", ""))
        take(under(assets, pack, `Demo~/assets/${pack.slug}-demo`, "files/"))
    }
    const there = fs.existsSync(root) ? readTree(root) : []
    const sources = new Set(pack.files.map((file) => file.path))
    const code = [...new Map([...[...files].map(([name, bytes]) => [name, bytes.toString("utf8")]), ...there.map((f) => [f.name, f.text])])]
        .filter(([name]) => /\.tsx?$/.test(name) && !name.endsWith(".d.ts") && !sources.has(name)).map(([, text]) => text).join("\n")

    // Resources/<the theme's own folder>/<picture>: that folder is for Unity, where every theme's Resources are one.
    take(under(assets, pack, "Resources", "").map((file) => ({ ...file, to: `art/${file.to.replace(/^[^/]+\//, "")}` })))
    const licence = assets.find((a) => a.path === `${path.posix.dirname(pack.asset)}/OFL.txt`)
    if (licence) files.set("art/OFL.txt", licence.bytes)

    const about = assets.find((a) => a.path === `${path.posix.dirname(pack.asset)}/theme.json`)
    const { kitSigns, keep = [] } = about ? JSON.parse(about.bytes.toString("utf8")) : {}
    // Pictures only an older version's source asks for: a game may still have that source, a cart gets the new one.
    for (const name of keep) files.delete(`art/${name}`)

    const has = new Set(fs.existsSync(root) ? assetNames(root) : [])
    const count = () => new Set([...has, ...[...files.keys()].filter(isAssetName)]).size
    const texts = new Map(pack.files.map((file) => [file.path, sourceOf(assets, file).toString("utf8")]))
    const left = new Set()
    if (count() > MAX_ASSETS) {
        for (const text of texts.values()) for (const name of unnamed(text, code, kitSigns)) if (!has.has(name) && files.delete(name)) left.add(name)
    }
    for (const [name, text] of texts) files.set(name, Buffer.from(text.replace(LISTED, (line, item, sort) => (left.has(`art/${sort}-${item}.png`) ? "" : line))))
    return { files: [...files].map(([to, bytes]) => ({ to, bytes })), left: left.size, count: count(), most: MAX_ASSETS }
}

/** One of the theme's source files, by what its Pack asset says of it. */
export function sourceOf(assets, file) {
    const asset = assets.find((a) => a.guid === file.guid)
    if (asset === undefined || asset.bytes === null) throw new Error(`the package has no ${file.path}`)
    return asset.bytes
}

const recordFolder = (root, slug) => path.join(root, ".oj", "themes", slug)

/** What earlier runs put in this cart: { demo, files: { <name>: <digest> } }. */
export function cartRecord(root, slug) {
    try { return JSON.parse(fs.readFileSync(path.join(recordFolder(root, slug), "files.json"), "utf8")) } catch { return { demo: false, files: {} } }
}

/** The themes this cart was given here that it still has a file of, by slug. A clone has no record of them; the site knows their files itself. */
export function cartThemes(root) {
    const all = path.join(root, ".oj", "themes")
    return !fs.existsSync(all) ? [] : fs.readdirSync(all)
        .filter((slug) => Object.keys(cartRecord(root, slug).files).some((name) => fs.existsSync(path.join(root, ...name.split("/"))))).sort()
}

/** Puts the files in the cart, and its guide and what was put there in .oj/themes/<slug>. Answers { kept, guide }, the guide null when the theme has none. */
export function putInCart(root, assets, pack, files, { demo }) {
    const before = cartRecord(root, pack.slug), folder = recordFolder(root, pack.slug)
    const kept = putFiles(root, files.map((file) => ({ ...file, was: before.files[file.to] })))
    const put = files.filter((file) => !kept.includes(file.to)).map((file) => [file.to, digest(file.bytes)])
    fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(path.join(folder, "files.json"), JSON.stringify({ demo: demo || before.demo, files: { ...before.files, ...Object.fromEntries(put) } }, null, 4) + "\n")
    const guide = assets.find((a) => a.path === `${path.posix.dirname(pack.asset)}/${GUIDE}`)
    if (guide) fs.writeFileSync(path.join(folder, GUIDE), guide.bytes)
    return { kept, guide: guide ? path.join(folder, GUIDE) : null }
}
