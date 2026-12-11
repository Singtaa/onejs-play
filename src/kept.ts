/**
 * Storage across loads, shared by everything the runtime keeps: what
 * `.texture()` bakes (tex/cache.ts) and what a cart puts in its `store`
 * (store.ts). Each is a **namespace**: its own IndexedDB database on the web,
 * its own folder under the player's `persistentDataPath` elsewhere, and its
 * own index and cap, so one never evicts the other.
 *
 * A value is a string or bytes. IndexedDB holds either as it is. In the
 * player a string is written as text and bytes cross to C# as base64 (as
 * `KeptTexture`'s pictures do) and are written as bytes.
 *
 * **Nothing here throws.** A full quota, a private window, a folder that
 * cannot be written: each reads as an empty store, and a value that could not
 * be kept is simply not there next load. Whatever is kept must be something
 * its owner can make again.
 */

declare const CS: any

/** What a namespace keeps: text, or bytes. */
export type KeptValue = string | Uint8Array

/** Where a namespace's values are kept: named values, as IndexedDB or a folder of files holds them. */
export interface CacheBackend {
    get(name: string): Promise<KeptValue | undefined>
    put(name: string, value: KeptValue): Promise<void>
    delete(name: string): Promise<void>
    /** Everything this namespace stored, index included. */
    clear(): Promise<void>
}

/** A 64-bit FNV-1a of the text's UTF-16 code units, as 16 hex digits: two lanes, about 4 ms a megabyte. */
export function hash64(text: string): string {
    let a = 0x811c9dc5, b = 0xcbf29ce4
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i)
        a = Math.imul(a ^ c, 0x01000193)
        b = Math.imul(b ^ c ^ (a >>> 15), 0x01000193)
    }
    return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0")
}

/**
 * A name as a file's name: two names are never one file, on a disk that
 * ignores case too. Digits and lowercase letters stay, `:` becomes `_` (so
 * the pictures' files keep the names they always had), and every other
 * character is `-` and its four hex digits. A name past 120 characters keeps
 * its first 100 and a hash of the whole.
 */
export function fileName(name: string): string {
    let out = ""
    for (let i = 0; i < name.length; i++) {
        const ch = name[i]
        out += /[0-9a-z]/.test(ch) ? ch : ch === ":" ? "_" : "-" + name.charCodeAt(i).toString(16).padStart(4, "0")
    }
    return out.length > 120 ? `${out.slice(0, 100)}-h${hash64(name)}` : out
}

/** A value's size as the cap counts it: a string's characters, or its bytes. */
export const keptSize = (value: KeptValue): number => typeof value === "string" ? value.length : value.byteLength

/** IndexedDB on this origin: one database, one store of named values. */
export function indexedDBBackend(idb: any, database: string, store = "values"): CacheBackend {
    let opened: Promise<any> | undefined
    const db = () => opened ??= new Promise<any>((resolve, reject) => {
        const req = idb.open(database, 1)
        req.onupgradeneeded = () => req.result.createObjectStore(store)
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
    })
    const run = async <T>(mode: "readonly" | "readwrite", act: (s: any) => any): Promise<T> => {
        const d = await db()
        return new Promise<T>((resolve, reject) => {
            const tx = d.transaction(store, mode)
            const req = act(tx.objectStore(store))
            tx.oncomplete = () => resolve(req.result)
            tx.onerror = () => reject(tx.error)
            tx.onabort = () => reject(tx.error)
        })
    }
    return {
        get: (name) => run<KeptValue | undefined>("readonly", (s) => s.get(name)),
        put: async (name, value) => { await run("readwrite", (s) => s.put(value, name)) },
        delete: async (name) => { await run("readwrite", (s) => s.delete(name)) },
        clear: async () => { await run("readwrite", (s) => s.clear()) },
    }
}

/**
 * A folder of files, for a native player: a string as `<dir>/<name>.txt`, bytes
 * as `<dir>/<name>.bin`, each name through `fileName`.
 */
export function filesBackend(dir: string): CacheBackend {
    const IO = CS.System.IO
    const base = (name: string) => `${dir}/${fileName(name)}`
    const drop = (p: string) => { if (IO.File.Exists(p)) IO.File.Delete(p) }
    return {
        async get(name) {
            const p = base(name)
            if (IO.File.Exists(`${p}.txt`)) return IO.File.ReadAllText(`${p}.txt`) as string
            if (IO.File.Exists(`${p}.bin`)) return fromBase64(CS.System.Convert.ToBase64String(IO.File.ReadAllBytes(`${p}.bin`)) as string)
            return undefined
        },
        async put(name, value) {
            IO.Directory.CreateDirectory(dir)
            const p = base(name)
            if (typeof value === "string") { drop(`${p}.bin`); IO.File.WriteAllText(`${p}.txt`, value) }
            else { drop(`${p}.txt`); IO.File.WriteAllBytes(`${p}.bin`, CS.System.Convert.FromBase64String(toBase64(value))) }
        },
        async delete(name) {
            const p = base(name)
            drop(`${p}.txt`); drop(`${p}.bin`)
        },
        async clear() {
            if (IO.Directory.Exists(dir)) IO.Directory.Delete(dir, true)
        },
    }
}

/** Where a namespace lives: its IndexedDB database (and store) on the web, its folder under `persistentDataPath` in a player. */
export interface Namespace {
    database: string
    /** The IndexedDB object store. Default "values". */
    store?: string
    /** Relative to `persistentDataPath`, "/"-separated. */
    folder: string
}

/** This host's storage for a namespace: IndexedDB on the web, the player's folder elsewhere, or none. */
export function hostBackend(ns: Namespace): CacheBackend | undefined {
    const idb = (globalThis as any).indexedDB
    if (idb !== undefined && idb !== null) return indexedDBBackend(idb, ns.database, ns.store)
    const root = typeof CS === "undefined" ? undefined : CS.UnityEngine?.Application?.persistentDataPath
    if (typeof root === "string" && root !== "" && CS.System?.IO?.File !== undefined) return filesBackend(`${root}/${ns.folder}`)
    return undefined
}

const INDEX = "index"
const INDEX_VERSION = 1
const record = (key: string) => `p:${key}`

interface Index {
    /** Each key's stored size and the clock when it was last used. */
    entries: Record<string, [size: number, used: number]>
    clock: number
}

export interface KeptCacheOptions {
    /** Stored characters or bytes to keep at most. */
    cap: number
}

/**
 * One namespace's values under a cap: the least recently used dropped to fit.
 * An index record holds each value's size and when it was last used, so
 * nothing is read to evict. Every operation runs in turn, and a failing
 * backend reads as empty: nothing here throws.
 */
export class KeptCache {
    private readonly backend: CacheBackend
    private cap: number
    private index: Index = { entries: {}, clock: 0 }
    private loaded: Promise<void> | undefined
    /** Every operation in turn, so two puts finishing together cannot write the index over each other. */
    private queue: Promise<unknown> = Promise.resolve()

    constructor(backend: CacheBackend, { cap }: KeptCacheOptions) {
        this.backend = backend
        this.cap = cap
    }

    /** Stored characters or bytes the index counts, once it has been read. */
    get size(): number {
        let total = 0
        for (const [size] of Object.values(this.index.entries)) total += size
        return total
    }

    /** A new cap; the next put trims to it. */
    setCap(cap: number): void {
        this.cap = cap
    }

    /** The value kept under `key`, or undefined. */
    get(key: string): Promise<KeptValue | undefined> {
        return this.serial(async () => {
            const entry = this.index.entries[key]
            if (entry === undefined) return undefined
            const value = await this.backend.get(record(key))
            if (value === undefined) {
                // The record went without the index: forget it.
                delete this.index.entries[key]
            } else {
                entry[1] = ++this.index.clock
            }
            await this.save()
            return value
        }, undefined)
    }

    /** Keeps `value` under `key`, dropping the least recently used to fit; whether it was kept. A value past the cap is not. */
    put(key: string, value: KeptValue): Promise<boolean> {
        return this.serial(async () => {
            const size = keptSize(value)
            if (size > this.cap) return false
            const entries = this.index.entries
            delete entries[key]
            let total = this.size
            const oldest = Object.entries(entries).sort((a, b) => a[1][1] - b[1][1])
            while (total + size > this.cap && oldest.length > 0) {
                const [k, [s]] = oldest.shift()!
                await this.backend.delete(record(k))
                delete entries[k]
                total -= s
            }
            await this.backend.put(record(key), value)
            entries[key] = [size, ++this.index.clock]
            await this.save()
            return true
        }, false)
    }

    /** Drops the value under `key`, if any. */
    delete(key: string): Promise<void> {
        return this.serial(async () => {
            if (this.index.entries[key] === undefined) return
            delete this.index.entries[key]
            await this.backend.delete(record(key))
            await this.save()
        }, undefined)
    }

    /** Drops every kept value. */
    clear(): Promise<void> {
        return this.serial(async () => {
            this.index = { entries: {}, clock: 0 }
            await this.backend.clear()
        }, undefined)
    }

    private serial<T>(work: () => Promise<T>, failed: T): Promise<T> {
        const run = this.queue.then(async () => {
            try {
                await this.load()
                return await work()
            } catch {
                return failed
            }
        })
        this.queue = run
        return run
    }

    private load(): Promise<void> {
        this.loaded ??= (async () => {
            let text: KeptValue | undefined
            try { text = await this.backend.get(INDEX) } catch { /* read as none */ }
            const parsed = parseIndex(typeof text === "string" ? text : undefined)
            if (parsed !== undefined) {
                this.index = parsed
                return
            }
            // No index, or one this version cannot read: whatever is stored is
            // uncounted, so start empty rather than grow past the cap.
            try { await this.backend.clear() } catch { /* nothing to drop */ }
        })()
        return this.loaded
    }

    private save(): Promise<void> {
        return this.backend.put(INDEX, JSON.stringify({ v: INDEX_VERSION, ...this.index }))
    }
}

function parseIndex(text: string | undefined): Index | undefined {
    if (text === undefined) return undefined
    try {
        const v = JSON.parse(text)
        if (v?.v !== INDEX_VERSION || typeof v.clock !== "number" || typeof v.entries !== "object" || v.entries === null) return undefined
        return { entries: v.entries, clock: v.clock }
    } catch {
        return undefined
    }
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
const B64_AT = (() => { const t = new Uint8Array(128); for (let i = 0; i < 64; i++) t[B64.charCodeAt(i)] = i; return t })()

/** Bytes as base64, in pieces, so a value of tens of megabytes never builds one argument list. */
export function toBase64(bytes: Uint8Array): string {
    const parts: string[] = []
    const CHUNK = 3 * 16384
    for (let o = 0; o < bytes.length; o += CHUNK) {
        const end = Math.min(bytes.length, o + CHUNK)
        let s = ""
        let i = o
        for (; i + 2 < end; i += 3) {
            const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2]
            s += B64[n >> 18] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63]
        }
        if (i < end) {
            const n = (bytes[i] << 16) | ((i + 1 < end ? bytes[i + 1] : 0) << 8)
            s += B64[n >> 18] + B64[(n >> 12) & 63] + (i + 1 < end ? B64[(n >> 6) & 63] : "=") + "="
        }
        parts.push(s)
    }
    return parts.join("")
}

/** Base64 back to bytes. */
export function fromBase64(text: string): Uint8Array {
    let end = text.length
    while (end > 0 && text.charCodeAt(end - 1) === 61) end--
    const out = new Uint8Array(Math.floor(end * 3 / 4))
    let o = 0
    for (let i = 0; i < end; i += 4) {
        const a = B64_AT[text.charCodeAt(i)], b = B64_AT[text.charCodeAt(i + 1)]
        const c = i + 2 < end ? B64_AT[text.charCodeAt(i + 2)] : 0, d = i + 3 < end ? B64_AT[text.charCodeAt(i + 3)] : 0
        const n = (a << 18) | (b << 12) | (c << 6) | d
        out[o++] = n >> 16
        if (i + 2 < end) out[o++] = (n >> 8) & 255
        if (i + 3 < end) out[o++] = n & 255
    }
    return out
}
