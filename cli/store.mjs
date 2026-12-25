/**
 * Stored files, from a terminal (play.onejs.com's docs/refs-and-assets.md, Part 2).
 *
 * A file of an asset type that is 64 KB or more leaves git: the commit holds
 * Git LFS's three line pointer and the bytes go to the site's store, named by
 * their SHA-256. Nothing about that is the person's to do. `ojplay init` makes
 * ojplay this clone's git filter and pre-push hook, in .git/config,
 * .git/info/attributes and .git/hooks, so nothing is committed for it:
 *
 *   git add     the clean filter writes the pointer and keeps the bytes in
 *               the cache, ~/.onejs-play/store/, when origin is the site's
 *               or not set yet; with any other origin the file stays whole
 *   git push    the hook sends the cache's bytes for every pointer the push
 *               carries that the store lacks, then git sends the pointers;
 *               to a remote that is not the site's it refuses a push whose
 *               tip holds a pointer, since nothing can take those bytes
 *   checkout    the smudge filter puts the real bytes back, from the cache or
 *               the store, so the working folder always holds the real file
 *
 * A file already committed keeps the form it was committed in, whole or as a
 * pointer, until its bytes change (committedForm): a new line here must not
 * make every clone's untouched files read as modified.
 *
 * One long-running filter process per git command (git's filter protocol,
 * version 2), not one node per file.
 *
 * The rule is the site's, copied, as cli/assets.mjs copies its asset rule:
 * PlaySite/src/store/config.mjs and pointer.ts. PlaySite's
 * src/store-rule-parity.test.ts holds the two to the same answers.
 */
import { createHash } from "node:crypto"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { ASSET_TYPES, isModelPack, isUploadableAsset } from "./assets.mjs"
import { home } from "./local.mjs"
import { addressFromRemote, sidFromRemote, tokenOf } from "./site.mjs"
import { COMMAND, PACKAGE } from "../build/command.mjs"

/** A file of a stored type at least this big leaves git. PlaySite STORE_MIN_BYTES. */
export const STORE_MIN_BYTES = 64 * 1024

/** Where the store serves a file a cart's own site does not answer for. PlaySite STORE_ORIGIN. */
export const STORE_ORIGIN = "https://store.onejsusercontent.com"

const LFS_TYPE = "application/vnd.git-lfs+json"
const VERSION = "version https://git-lfs.github.com/spec/v1"
const MAX_POINTER_BYTES = 1024
const HOOK_MARK = "# ojplay pre-push: sends stored files before the push"

/** Files asked about in one request. The site takes 1000, and looks each of them up in its bucket. */
const BATCH = 300
/** Files moved at once, below BIG_BYTES. A bigger one moves alone, since it is held in memory whole. */
const AT_ONCE = 8
const BIG_BYTES = 8 * 1024 * 1024
/** A push of more files than this says one line per request rather than one per file. */
const SAID_SINGLY = 20

/** Whether a file at `name` of `size` bytes leaves git. */
export function isStored(name, size) {
    return size >= STORE_MIN_BYTES && isUploadableAsset(name)
}

/** The store's object key for these bytes under this name. PlaySite storeKey. */
export function storeKey(sha256, name) {
    const base = name.slice(name.lastIndexOf("/") + 1)
    const dot = base.lastIndexOf(".")
    return dot <= 0 ? sha256 : sha256 + base.slice(dot).toLowerCase()
}

export function formatPointer({ sha256, size }) {
    return `${VERSION}\noid sha256:${sha256}\nsize ${size}\n`
}

/** The pointer `data` spells, or null when it is a file. PlaySite parsePointer. */
export function parsePointer(data) {
    const length = typeof data === "string" ? data.length : data.byteLength
    if (length === 0 || length > MAX_POINTER_BYTES) return null
    const text = typeof data === "string" ? data : Buffer.from(data).toString("utf8")
    if (!text.startsWith(`${VERSION}\n`) || !text.endsWith("\n")) return null
    let sha256 = null
    let size = null
    let previous = ""
    for (const line of text.slice(VERSION.length + 1, -1).split("\n")) {
        const space = line.indexOf(" ")
        if (space <= 0) return null
        const key = line.slice(0, space)
        const value = line.slice(space + 1)
        if (key <= previous) return null
        previous = key
        if (key === "oid") {
            const m = /^sha256:([0-9a-f]{64})$/.exec(value)
            if (m === null) return null
            sha256 = m[1]
        } else if (key === "size") {
            if (!/^(0|[1-9][0-9]{0,15})$/.test(value)) return null
            size = Number(value)
        } else if (!/^ext-\d+-[a-z0-9]+$/.test(key)) {
            return null
        }
    }
    return sha256 === null || size === null ? null : { sha256, size }
}

const sha256Of = (data) => createHash("sha256").update(data).digest("hex")

const sizeLabel = (n) => n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`

/** Names for a sentence, the first five of a long list. */
const nameList = (names) => names.length <= 6 ? names.join(", ") : `${names.slice(0, 5).join(", ")} and ${names.length - 5} more`

function* batches(files) {
    for (let at = 0; at < files.length; at += BATCH) yield files.slice(at, at + BATCH)
}

/** Runs `work` on each of `items` ({ size }), AT_ONCE at a time, then the big ones one by one. */
async function several(items, work) {
    const small = items.filter((i) => i.size < BIG_BYTES)
    let next = 0
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, small.length) }, async () => {
        while (next < small.length) await work(small[next++])
    }))
    for (const item of items) if (item.size >= BIG_BYTES) await work(item)
}

export function storeDir() {
    return path.join(home(), "store")
}

export function cached(sha256) {
    return path.join(storeDir(), sha256.slice(0, 2), sha256)
}

/** Writes bytes into the cache whole, under their final name only once they are all there. */
function keep(sha256, data) {
    const file = cached(sha256)
    if (fs.existsSync(file)) return
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const partial = `${file}.${process.pid}.partial`
    fs.writeFileSync(partial, data)
    fs.renameSync(partial, file)
}

function readCached(sha256, size) {
    try {
        const data = fs.readFileSync(cached(sha256))
        return data.byteLength === size ? data : null
    } catch {
        return null
    }
}

/**
 * Whether this clone's commits may hold pointers: its origin is one of the
 * site's remotes, whose store takes the bytes, or it has no origin yet, whose
 * first push makes one (`ojplay push`). A pointer pushed anywhere else would
 * carry no bytes at all.
 */
export function storesHere(cwd) {
    const origin = gitOut(["remote", "get-url", "origin"], cwd)?.trim()
    return !origin || lfsEndpoint(origin) !== null
}

/** The id git gives `data` as a blob, in the hash that `like`, an id of the same repository, is in. */
function blobId(data, like) {
    return createHash(like.length === 64 ? "sha256" : "sha1").update(`blob ${data.byteLength}\0`).update(data).digest("hex")
}

/**
 * Asks how this clone's index holds a file: `(name, data, pointer)` answers
 * "whole" or "pointer" when it holds these very bytes in that form, else null.
 * The index is read once, at the first question.
 */
export function committedForm(cwd) {
    let ids = null
    return (name, data, pointer) => {
        if (ids === null) {
            ids = new Map()
            for (const entry of (gitOut(["ls-files", "-s", "-z", "--full-name"], cwd) ?? "").split("\0")) {
                const m = /^\d+ ([0-9a-f]+) 0\t(.+)$/s.exec(entry)
                if (m !== null) ids.set(m[2], m[1])
            }
        }
        const id = ids.get(name)
        if (id === undefined) return null
        return blobId(data, id) === id ? "whole" : blobId(pointer, id) === id ? "pointer" : null
    }
}

/**
 * What `git add` stores for the file at `name`: its pointer when it leaves git,
 * else the file. `stores` is storesHere for the clone; false keeps every file
 * whole. `committed` is committedForm for the clone: a file whose bytes have not
 * changed stays as it was committed, whatever its size.
 */
export function clean(name, data, { stores = true, committed = () => null } = {}) {
    if (!stores || !isUploadableAsset(name) || parsePointer(data) !== null) return data
    const sha256 = sha256Of(data)
    const pointer = Buffer.from(formatPointer({ sha256, size: data.byteLength }))
    const form = committed(name, data, pointer) ?? (isStored(name, data.byteLength) ? "pointer" : "whole")
    if (form === "whole") return data
    keep(sha256, data)
    return pointer
}

/**
 * What a checkout writes for the file at `name`: the real bytes behind a
 * pointer, from the cache or else the store. A pointer whose bytes cannot be
 * had stays a pointer, with a line saying why, so a clone without a network
 * still checks out.
 */
export async function smudge(name, data, { cwd, say = (line) => process.stderr.write(`[ojplay] ${line}\n`) } = {}) {
    const pointer = parsePointer(data)
    if (pointer === null) return data
    const have = readCached(pointer.sha256, pointer.size)
    if (have !== null) return have
    sayMissing(await fetchStored(cwd, [{ ...pointer, name }]), say)
    return readCached(pointer.sha256, pointer.size) ?? data
}

/** Says which files a checkout leaves as pointers, a line per reason. `failed` is fetchStored's answer. */
function sayMissing(failed, say) {
    const reasons = new Map()
    for (const [name, why] of failed) reasons.set(why, [...(reasons.get(why) ?? []), name])
    for (const [why, names] of reasons) say(`${nameList(names)} ${names.length === 1 ? "is left as a pointer" : "are left as pointers"}: ${why}`)
}

function gitOut(args, cwd) {
    const r = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    return r.status === 0 ? r.stdout : null
}

/** The cart's LFS endpoint when `url` is one of the site's remotes, else null. */
export function lfsEndpoint(url) {
    if (typeof url !== "string" || (sidFromRemote(url) === null && addressFromRemote(url) === null)) return null
    return `${url.replace(/\/$/, "")}/info/lfs`
}

/**
 * The headers for the transfer the site's `action` names: the ones it asks
 * for, and the token only when the bytes are the site's own to move, as a
 * private cart's are where no bucket signs for them. A signed URL carries its own.
 */
function transferHeaders(action, endpoint, bearer) {
    const sameSite = new URL(action.href).origin === new URL(endpoint).origin
    return { ...action.header, ...(sameSite && bearer ? { authorization: `Bearer ${bearer}` } : {}) }
}

async function lfsBatch(endpoint, operation, objects, bearer) {
    const response = await fetch(`${endpoint}/objects/batch`, {
        method: "POST",
        headers: {
            accept: LFS_TYPE, "content-type": LFS_TYPE,
            ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
        },
        body: JSON.stringify({ operation, transfers: ["basic"], objects, hash_algo: "sha256" }),
    })
    const text = await response.text()
    let body
    try { body = JSON.parse(text) } catch { throw new Error(`${response.status} from ${new URL(endpoint).host}: ${text.slice(0, 200)}`) }
    if (!response.ok) throw new Error(body.message ?? `${response.status} from ${new URL(endpoint).host}`)
    return body.objects
}

/**
 * Puts the bytes of `files` ({ sha256, size, name }) in the cache, through the
 * cart's own remote when it is the site's, each checked against its hash.
 * Answers the ones that did not come: name to why.
 */
export async function fetchStored(cwd, files) {
    const failed = new Map()
    const endpoint = lfsEndpoint(gitOut(["remote", "get-url", "origin"], cwd)?.trim())
    const bearer = endpoint === null ? null : tokenOf(cwd)
    for (const part of batches(files)) {
        const answers = new Map()
        if (endpoint !== null) {
            try {
                const asked = part.map((f) => ({ oid: f.sha256, size: f.size, name: f.name }))
                for (const answer of await lfsBatch(endpoint, "download", asked, bearer)) answers.set(answer.oid, answer)
            } catch (error) {
                for (const f of part) failed.set(f.name, error.message)
                continue
            }
        }
        await several(part, async ({ sha256, size, name }) => {
            try {
                const answer = answers.get(sha256)
                if (answer?.error) throw new Error(answer.error.message)
                if (endpoint !== null && !answer?.actions?.download) throw new Error("the site did not say where it is")
                const href = answer?.actions.download.href ?? `${STORE_ORIGIN}/${storeKey(sha256, name)}`
                const response = await fetch(href, answer ? { headers: transferHeaders(answer.actions.download, endpoint, bearer) } : {})
                if (!response.ok) throw new Error(`${response.status} from ${new URL(href).host}`)
                const data = Buffer.from(await response.arrayBuffer())
                if (data.byteLength !== size || sha256Of(data) !== sha256) throw new Error("the bytes that came back are not the file the pointer names")
                keep(sha256, data)
            } catch (error) {
                failed.set(name, error.message)
            }
        })
    }
    return failed
}

// ---------- git's long-running filter protocol, version 2 ----------

const FLUSH = Symbol("flush")
const MAX_PACKET = 65516

/** Reads pkt-lines from a stream: a Buffer per packet, FLUSH for 0000, null at the end. */
function packets(stream) {
    const chunks = []
    let length = 0
    let ended = false
    let wake = null
    stream.on("data", (chunk) => { chunks.push(chunk); length += chunk.length; wake?.() })
    stream.on("end", () => { ended = true; wake?.() })
    const need = async (n) => {
        while (length < n) {
            if (ended) return false
            await new Promise((resolve) => { wake = resolve })
            wake = null
        }
        return true
    }
    const take = (n) => {
        const out = Buffer.allocUnsafe(n)
        let at = 0
        while (at < n) {
            const head = chunks[0]
            const used = Math.min(head.length, n - at)
            head.copy(out, at, 0, used)
            at += used
            if (used === head.length) chunks.shift()
            else chunks[0] = head.subarray(used)
        }
        length -= n
        return out
    }
    return async () => {
        if (!await need(4)) return null
        const size = parseInt(take(4).toString("ascii"), 16)
        if (size === 0) return FLUSH
        if (!await need(size - 4)) return null
        return take(size - 4)
    }
}

function writer(stream) {
    const out = []
    const pkt = (data) => {
        const buf = typeof data === "string" ? Buffer.from(data) : data
        for (let at = 0; at < buf.length; at += MAX_PACKET) {
            const part = buf.subarray(at, at + MAX_PACKET)
            out.push(Buffer.from((part.length + 4).toString(16).padStart(4, "0")), part)
        }
    }
    return {
        text: (line) => pkt(`${line}\n`),
        data: pkt,
        flush: () => out.push(Buffer.from("0000")),
        send: () => new Promise((resolve) => {
            const all = Buffer.concat(out.splice(0))
            if (stream.write(all)) resolve()
            else stream.once("drain", resolve)
        }),
    }
}

async function lines(read) {
    const out = []
    for (;;) {
        const p = await read()
        if (p === null) return null
        if (p === FLUSH) return out
        out.push(p.toString("utf8").replace(/\n$/, ""))
    }
}

/**
 * `ojplay filter-process`, which git starts as this clone's filter.oj.process.
 *
 * A checkout of files the cache lacks is delayed (git's word): git hands over
 * every path first, then asks which are ready, so their bytes are fetched
 * several at once rather than one path at a time.
 */
export async function filterProcess({ input = process.stdin, output = process.stdout, cwd = process.cwd() } = {}) {
    const read = packets(input)
    const w = writer(output)
    const hello = await lines(read)
    if (hello === null || hello[0] !== "git-filter-client" || !hello.includes("version=2")) {
        throw new Error("filter-process is started by git, as filter.oj.process")
    }
    w.text("git-filter-server"); w.text("version=2"); w.flush()
    await w.send()
    const offered = await lines(read)
    for (const capability of ["clean", "smudge", "delay"]) {
        if (offered?.includes(`capability=${capability}`)) w.text(`capability=${capability}`)
    }
    w.flush()
    await w.send()

    const stores = storesHere(cwd)
    const committed = committedForm(cwd)
    const say = (line) => process.stderr.write(`[ojplay] ${line}\n`)
    /** Delayed paths, each to the pointer git gave for it: git asks again with no content. */
    const delayed = new Map()
    let waiting = []
    for (;;) {
        const headers = await lines(read)
        if (headers === null) return 0
        const field = (key) => headers.find((h) => h.startsWith(`${key}=`))?.slice(key.length + 1)
        if (field("command") === "list_available_blobs") {
            // Every path named is asked for again, also one whose bytes did not come: it stays a pointer.
            const part = waiting.splice(0, BATCH)
            if (part.length > 0) sayMissing(await fetchStored(cwd, part), say)
            for (const { name } of part) w.text(`pathname=${name}`)
            w.flush()
            w.text("status=success"); w.flush()
            await w.send()
            continue
        }
        const parts = []
        for (;;) {
            const p = await read()
            if (p === null) return 0
            if (p === FLUSH) break
            parts.push(p)
        }
        const content = Buffer.concat(parts)
        const name = field("pathname") ?? ""
        const pointer = field("can-delay") === "1" ? parsePointer(content) : null
        if (pointer !== null && readCached(pointer.sha256, pointer.size) === null) {
            delayed.set(name, { data: content, pointer })
            waiting.push({ ...pointer, name })
            w.text("status=delayed"); w.flush()
            await w.send()
            continue
        }
        try {
            const late = delayed.get(name)
            delayed.delete(name)
            const result = field("command") === "clean" ? clean(name, content, { stores, committed })
                : late !== undefined ? readCached(late.pointer.sha256, late.pointer.size) ?? late.data
                    : await smudge(name, content, { cwd, say })
            w.text("status=success"); w.flush()
            w.data(result); w.flush()
            w.flush()
        } catch (error) {
            process.stderr.write(`[ojplay] ${name}: ${error.message}\n`)
            w.text("status=error"); w.flush()
        }
        await w.send()
    }
}

// ---------- sending a push's stored files ----------

/**
 * The asset objects reachable from the pushed tips that the remote may lack.
 */
function assetsToPush(cwd, updates, remoteName) {
    const tips = updates.filter((u) => !/^0+$/.test(u.localSha)).map((u) => u.localSha)
    const names = new Map()
    if (tips.length === 0) return names
    const known = updates.map((u) => u.remoteSha).filter((sha) => !/^0+$/.test(sha) && gitOut(["cat-file", "-e", sha], cwd) !== null)
    const listed = gitOut(["rev-list", "--objects", ...tips, "--not", ...known, `--remotes=${remoteName}`], cwd) ?? ""
    for (const line of listed.split("\n")) {
        const space = line.indexOf(" ")
        const name = line.slice(space + 1)
        // A model pack is not stored, but the push has to see it to refuse it.
        if (space > 0 && (isUploadableAsset(name) || isModelPack(name))) names.set(line.slice(0, space), name)
    }
    return names
}

/** Which of `names` (blob oid to path) are pointers, as { sha256, size, name }, one per stored object. */
function pointersAmong(cwd, names) {
    if (names.size === 0) return []
    const checked = spawnSync("git", ["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"], {
        cwd, input: [...names.keys()].join("\n") + "\n", encoding: "utf8",
    }).stdout
    const small = checked.split("\n").map((l) => l.split(" "))
        .filter(([, type, size]) => type === "blob" && Number(size) <= MAX_POINTER_BYTES).map(([oid]) => oid)
    if (small.length === 0) return []
    const out = spawnSync("git", ["cat-file", "--batch"], { cwd, input: small.join("\n") + "\n", maxBuffer: 64 * 1024 * 1024 }).stdout
    const found = new Map()
    let at = 0
    while (at < out.length) {
        const eol = out.indexOf(10, at)
        const [oid, , size] = out.subarray(at, eol).toString("utf8").split(" ")
        const body = out.subarray(eol + 1, eol + 1 + Number(size))
        at = eol + 1 + Number(size) + 1
        const pointer = parsePointer(body)
        const name = names.get(oid)
        if (pointer !== null && name !== undefined) found.set(`${pointer.sha256} ${storeKey(pointer.sha256, name)}`, { ...pointer, name })
    }
    return [...found.values()]
}

/** The pointers in the trees of the pushed tips: what a clone of the push checks out. */
export function pointersAtTips(cwd, updates) {
    const names = new Map()
    for (const u of updates) {
        if (/^0+$/.test(u.localSha)) continue
        const listed = gitOut(["ls-tree", "-r", "-z", u.localSha], cwd) ?? ""
        for (const entry of listed.split("\0")) {
            const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/s.exec(entry)
            if (m !== null && isUploadableAsset(m[2])) names.set(m[1], m[2])
        }
    }
    return pointersAmong(cwd, names)
}

/** The one step that turns committed pointers back into whole files, for a clone whose origin is not the site's. */
export const UNSTORE_STEP = `git add --renormalize . && git commit -m "Keep stored files whole"`

/**
 * Sends what the store lacks of `files` through the cart's LFS endpoint, saying
 * a line each, or a line a request when there are many. Answers how many were
 * sent. What a failed push sent stays in the store, so the next one goes on
 * from there.
 */
export async function sendStored(cwd, endpoint, files, { bearer, say }) {
    const problems = []
    const singly = files.length <= SAID_SINGLY
    let sent = 0
    let had = 0
    for (const part of batches(files)) {
        const answers = await lfsBatch(endpoint, "upload", part.map((f) => ({ oid: f.sha256, size: f.size, name: f.name })), bearer)
        await several(answers, async (answer) => {
            const file = part.find((f) => f.sha256 === answer.oid && f.size === answer.size)
            const name = file?.name ?? answer.oid
            try {
                if (answer.error) throw new Error(answer.error.message)
                if (!answer.actions?.upload) {
                    had++
                    if (singly) say(`assets: ${name} ${sizeLabel(answer.size)}, already stored`)
                    return
                }
                await sendOne(cwd, endpoint, answer, file, bearer)
                sent++
                if (singly) say(`assets: ${name} ${sizeLabel(answer.size)}, sent`)
            } catch (error) {
                problems.push(`${name}: ${error.message}`)
            }
        })
        if (problems.length > 0) throw new Error([...problems.slice(0, SAID_SINGLY), ...(problems.length > SAID_SINGLY ? [`and ${problems.length - SAID_SINGLY} more`] : [])].join("\n"))
        if (!singly) say(`assets: ${sent + had} of ${files.length} files, ${sent} sent, ${had} already stored`)
    }
    return sent
}

/** Sends one file's bytes where the site's `answer` says, and has the site verify them. Throws what went wrong. */
async function sendOne(cwd, endpoint, answer, file, bearer) {
    const data = readCached(answer.oid, answer.size) ?? fromWorkingTree(cwd, file)
    if (data === null) throw new Error(`its bytes are not in ${storeDir()} or the working folder. Check out the commit that added it and run ${COMMAND} push again.`)
    const put = await fetch(answer.actions.upload.href, {
        method: "PUT",
        headers: transferHeaders(answer.actions.upload, endpoint, bearer),
        body: data,
    })
    // 412: the store already had these bytes under this name, which is what was wanted.
    if (!put.ok && put.status !== 412) throw new Error(`the store answered ${put.status}: ${(await put.text()).slice(0, 200)}`)
    if (!answer.actions.verify) return
    const verified = await fetch(answer.actions.verify.href, {
        method: "POST",
        headers: { accept: LFS_TYPE, "content-type": LFS_TYPE, ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
        body: JSON.stringify({ oid: answer.oid, size: answer.size }),
    })
    if (!verified.ok) throw new Error((await verified.json().catch(() => ({}))).message ?? `verify answered ${verified.status}`)
}

function fromWorkingTree(cwd, file) {
    if (file === undefined) return null
    try {
        const data = fs.readFileSync(path.join(cwd, file.name))
        return sha256Of(data) === file.sha256 ? data : null
    } catch {
        return null
    }
}

/** `ojplay pre-push <remote> <url>`, which git runs with the refs being pushed on stdin. */
export async function prePush(cwd, remoteName, url, stdin, { say = (line) => process.stderr.write(`[ojplay] ${line}\n`) } = {}) {
    const endpoint = lfsEndpoint(url)
    const updates = stdin.split("\n").filter((l) => l.trim() !== "").map((l) => {
        const [localRef, localSha, remoteRef, remoteSha] = l.split(" ")
        return { localRef, localSha, remoteRef, remoteSha }
    })
    if (endpoint === null) {
        // Nothing here can take a pointer's bytes, so a clone of this push
        // would get the pointer and never the file. Earlier commits are not
        // held to it: rewriting history is not ours to ask for.
        const stuck = pointersAtTips(cwd, updates)
        if (stuck.length === 0) return 0
        const names = [...new Set(stuck.map((f) => f.name))].sort()
        say([
            `nothing was pushed: ${url} is not a play.onejs.com remote, so it cannot take stored files' bytes, and this push would leave ${names.length === 1 ? "this file" : "these files"} as a pointer there:`,
            ...names.map((n) => `  ${n}`),
            storesHere(cwd)
                ? `This clone's origin is the site's, so its commits store big files outside git: push them to the site (${COMMAND} push), not here.`
                : `Commit ${names.length === 1 ? "it" : "them"} whole, then push again: ${UNSTORE_STEP}`,
        ].join("\n"))
        return 1
    }
    const objects = assetsToPush(cwd, updates, remoteName)
    const modelPacks = [...new Set([...objects.values()].filter(isModelPack))].sort()
    if (modelPacks.length > 0) {
        say(`nothing was pushed: upload model packs to their private cart separately and keep them out of the commits being pushed: ${modelPacks.join(", ")}`)
        return 1
    }
    const files = pointersAmong(cwd, objects)
    if (files.length === 0) return 0
    const bearer = tokenOf(cwd)
    if (!bearer) {
        say(`this push carries ${files.length} stored file${files.length === 1 ? "" : "s"}, and sending them needs a login: ${COMMAND} login`)
        return 1
    }
    try {
        await sendStored(cwd, endpoint, files, { bearer, say })
        return 0
    } catch (error) {
        say(`nothing was pushed, because a stored file could not be sent:\n${error.message}`)
        return 1
    }
}

// ---------- setting a clone up ----------

/** How git runs this ojplay: this install's own file, or npx for a copy npx will clear away. */
export function ojCommand() {
    const own = path.join(import.meta.dirname, "oj.mjs")
    if (own.split(path.sep).includes("_npx")) {
        const version = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "package.json"), "utf8")).version
        return `npx --yes ${PACKAGE}@${version}`
    }
    return `node '${own.replace(/'/g, `'\\''`)}'`
}

/** The lines .git/info/attributes needs: every stored type through filter oj. */
export function attributeRules() {
    const exts = Object.keys(ASSET_TYPES).filter((ext) => isUploadableAsset(`x${ext}`))
    return exts.flatMap((ext) => [`*${ext} filter=oj -text`, `*${ext.toUpperCase()} filter=oj -text`]).join("\n") + "\n"
}

/**
 * Makes ojplay this clone's filter and pre-push hook, then puts the real
 * bytes behind any pointer the checkout left. Safe to run twice. Answers one
 * line per thing it did or left alone.
 */
export function setupStore(root) {
    const gitDir = gitOut(["rev-parse", "--absolute-git-dir"], root)?.trim()
    if (!gitDir) return ["stored files: not a git repository yet, so git was not set up for them"]
    const lines = []
    const run = ojCommand()
    spawnSync("git", ["config", "filter.oj.process", `${run} filter-process`], { cwd: root })
    spawnSync("git", ["config", "filter.oj.required", "true"], { cwd: root })

    const attributes = path.join(gitDir, "info", "attributes")
    const have = fs.existsSync(attributes) ? fs.readFileSync(attributes, "utf8") : ""
    const missing = attributeRules().split("\n").filter((rule) => rule !== "" && !have.split("\n").includes(rule))
    if (missing.length > 0) {
        fs.mkdirSync(path.dirname(attributes), { recursive: true })
        fs.writeFileSync(attributes, (have === "" || have.endsWith("\n") ? have : have + "\n") + missing.join("\n") + "\n")
    }

    const hook = path.resolve(root, gitOut(["rev-parse", "--git-path", "hooks/pre-push"], root).trim())
    const script = `#!/bin/sh\n${HOOK_MARK}\nexec ${run} pre-push "$@"\n`
    const existing = fs.existsSync(hook) ? fs.readFileSync(hook, "utf8") : null
    if (existing !== null && !existing.includes(HOOK_MARK)) {
        lines.push(`stored files: left your pre-push hook alone; add this line to it: ${run} pre-push "$@"`)
    } else {
        fs.mkdirSync(path.dirname(hook), { recursive: true })
        fs.writeFileSync(hook, script, { mode: 0o755 })
        fs.chmodSync(hook, 0o755)
    }
    const stores = storesHere(root)
    if (stores) lines.push(`stored files: files of ${sizeLabel(STORE_MIN_BYTES)} or more leave git; their bytes are kept in ${storeDir()}`)
    else lines.push(`stored files: origin is not a play.onejs.com remote, so files stay whole in git here; a push there refuses a pointer`)

    const pointers = pointerFiles(root)
    if (pointers.length > 0) {
        for (const name of pointers) fs.rmSync(path.join(root, name))
        // By stdin: a cart's stored files can be more names than a command line holds on Windows.
        spawnSync("git", ["--literal-pathspecs", "checkout", "--pathspec-from-file=-", "--pathspec-file-nul"], {
            cwd: root, input: pointers.join("\0"), stdio: ["pipe", "ignore", "inherit"],
        })
        const still = pointerFiles(root)
        lines.push(`stored files: ${pointers.length - still.length} of ${pointers.length} fetched${still.length > 0 ? `; still pointers: ${nameList(still)}` : ""}`)
    }
    const committed = stores ? [] : pointersAtTips(root, [{ localSha: "HEAD" }])
    if (committed.length > 0) {
        const names = [...new Set(committed.map((f) => f.name))].sort()
        lines.push(`stored files: ${nameList(names)} ${names.length === 1 ? "is" : "are"} committed as a pointer, which a push to origin refuses; commit ${names.length === 1 ? "it" : "them"} whole: ${UNSTORE_STEP}`)
    }
    const raw = stores ? rawStoredFiles(root) : []
    if (raw.length > 0) {
        lines.push(`stored files: ${nameList(raw)} ${raw.length === 1 ? "is" : "are"} still whole in git; ${raw.length === 1 ? "it leaves" : "each leaves"} the next time it changes`)
    }
    return lines
}

/** Tracked files of a stored type whose working copy is a pointer. */
function pointerFiles(root) {
    const listed = gitOut(["ls-files", "-z"], root) ?? ""
    return listed.split("\0").filter((name) => {
        if (name === "" || !isUploadableAsset(name)) return false
        try {
            const file = path.join(root, name)
            if (fs.statSync(file).size > MAX_POINTER_BYTES) return false
            // A clone made before these attributes existed checks a pointer out
            // with CRLF under core.autocrlf, as Windows' git does by default.
            return parsePointer(fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n")) !== null
        } catch {
            return false
        }
    })
}

/** Tracked files committed whole that the rule would store: each leaves git the next time its bytes change. */
function rawStoredFiles(root) {
    const names = new Map()
    for (const entry of (gitOut(["ls-files", "-s", "-z"], root) ?? "").split("\0")) {
        const m = /^\d+ ([0-9a-f]+) \d\t(.+)$/s.exec(entry)
        if (m !== null && isUploadableAsset(m[2])) names.set(m[2], m[1])
    }
    if (names.size === 0) return []
    const sizes = new Map(spawnSync("git", ["cat-file", "--batch-check=%(objectname) %(objectsize)"], {
        cwd: root, input: [...names.values()].join("\n") + "\n", encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
    }).stdout.split("\n").map((line) => line.split(" ")))
    return [...names].filter(([, id]) => Number(sizes.get(id)) >= STORE_MIN_BYTES).map(([name]) => name)
}
