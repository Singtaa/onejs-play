/**
 * Reading a .unitypackage and putting its files in a Unity project without
 * opening Unity: a gzipped tar with one folder per asset, named by its GUID,
 * holding `asset` (not for a folder), `asset.meta` and `pathname`.
 */
import fs from "node:fs"
import path from "node:path"
import { gunzipSync } from "node:zlib"

const BLOCK = 512
/** Far more than any theme unpacks to, and little enough that a bad file cannot fill the memory. */
const MOST_BYTES = 512 * 1024 * 1024
const GUID = /^[0-9a-f]{32}$/

function* tarEntries(tar) {
    const text = (at, size) => tar.toString("utf8", at, at + size).replace(/\0.*$/s, "")
    for (let at = 0; at + BLOCK <= tar.length;) {
        const name = text(at, 100)
        if (name === "") return
        const prefix = text(at + 257, 5) === "ustar" ? text(at + 345, 155) : ""
        const size = parseInt(text(at + 124, 12).trim() || "0", 8)
        const from = at + BLOCK
        if (!Number.isInteger(size) || from + size > tar.length) throw new Error("the package is damaged")
        const type = String.fromCharCode(tar[at + 156])
        if (type === "0" || type === "\0") yield { name: prefix === "" ? name : `${prefix}/${name}`, bytes: tar.subarray(from, from + size) }
        at = from + Math.ceil(size / BLOCK) * BLOCK
    }
}

/** Whether `file` is a plain path under Assets that stays there on every system. */
function staysInAssets(file) {
    const parts = file.split("/")
    return parts[0] === "Assets" && parts.length > 1 && !/[\\:]/.test(file) && [...file].every((ch) => ch >= " ")
        && parts.every((part) => part !== "" && part !== "." && part !== "..")
}

/** The package's assets as { guid, path, meta, bytes }, folders with no bytes. Throws on anything that is not a clean package. */
export function readPackage(packed) {
    const found = new Map()
    for (const { name, bytes } of tarEntries(gunzipSync(packed, { maxOutputLength: MOST_BYTES }))) {
        const [guid, part, ...more] = name.replace(/^\.\//, "").split("/")
        if (!GUID.test(guid) || more.length > 0) continue
        const asset = found.get(guid) ?? { guid, path: null, meta: null, bytes: null }
        if (part === "asset") asset.bytes = bytes
        if (part === "asset.meta") asset.meta = bytes
        // Unity writes a second line after the path; only the first is the path.
        if (part === "pathname") asset.path = bytes.toString("utf8").split("\n")[0].trim()
        found.set(guid, asset)
    }
    const assets = [...found.values()]
    if (assets.length === 0) throw new Error("the package holds nothing")
    for (const asset of assets) {
        if (asset.path === null || asset.meta === null) throw new Error("the package is damaged")
        if (!staysInAssets(asset.path)) throw new Error(`the package names a file outside Assets: ${asset.path.slice(0, 200)}`)
    }
    return assets.sort((a, b) => (a.path < b.path ? -1 : 1))
}

export function guidIn(metaFile) {
    try {
        return /^guid: ([0-9a-f]{32})\s*$/m.exec(fs.readFileSync(metaFile, "utf8"))?.[1] ?? null
    } catch {
        return null
    }
}

/** Whether Unity leaves the file alone: it, or a folder it is in, ends in a tilde. */
const hidden = (at) => at.split("/").some((part) => part.endsWith("~"))

/** Where the project already keeps each of these GUIDs, as paths from its root. */
function placesOf(project, guids) {
    const places = new Map()
    const visit = (folder) => {
        for (const entry of fs.readdirSync(path.join(project, folder), { withFileTypes: true })) {
            if (entry.name.startsWith(".") || entry.name.endsWith("~")) continue
            const at = `${folder}/${entry.name}`
            if (entry.isDirectory()) visit(at)
            else if (entry.name.endsWith(".meta")) {
                const guid = guidIn(path.join(project, at))
                if (guid !== null && guids.has(guid)) places.set(guid, at.slice(0, -".meta".length))
            }
        }
    }
    visit("Assets")
    return places
}

/**
 * Writes the package into the project the way Unity's own import does: an
 * asset whose GUID is already somewhere in Assets is updated there, also when
 * it was moved, and any other goes where the package says. Everything is
 * checked before the first file is written. A file in a tilde folder, which
 * Unity never looks into, goes beside the rest and gets no .meta. Answers
 * { files, before }: where each asset is now, and what the files that were
 * there with other contents held, both by GUID.
 */
export function install(project, assets) {
    const places = placesOf(project, new Set(assets.map((asset) => asset.guid)))
    const plan = []
    for (const asset of assets) {
        let at = places.get(asset.guid)
        if (at === undefined) {
            // Beside its folder, when that folder was moved.
            const parent = plan.find((done) => done.asset.bytes === null && done.asset.path === path.posix.dirname(asset.path))
            at = parent === undefined ? asset.path : `${parent.at}/${path.posix.basename(asset.path)}`
            const other = hidden(at) ? null : guidIn(path.join(project, `${at}.meta`))
            if (other !== null && asset.bytes !== null) throw new Error(`${at} is a different file in this project. Move or delete it, then run this again. Nothing was changed`)
        }
        plan.push({ asset, at })
    }
    const before = new Map()
    for (const { asset, at } of plan) {
        const file = path.join(project, at)
        if (asset.bytes === null) fs.mkdirSync(file, { recursive: true })
        else {
            fs.mkdirSync(path.dirname(file), { recursive: true })
            const had = fs.existsSync(file) ? fs.readFileSync(file) : null
            if (had !== null && !had.equals(asset.bytes)) before.set(asset.guid, had)
            fs.writeFileSync(file, asset.bytes)
        }
        if (hidden(at)) continue
        // A folder that is already there under another GUID keeps its own.
        if (asset.bytes !== null || !fs.existsSync(`${file}.meta`)) fs.writeFileSync(`${file}.meta`, asset.meta)
    }
    return { files: new Map(plan.map(({ asset, at }) => [asset.guid, at])), before }
}
