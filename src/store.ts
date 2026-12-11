/**
 * A cart's store across loads: what it made once and would rather read back
 * next time than make again (a baked map, a built navmesh, a long search's
 * answer).
 *
 *     const kept = await store.get("map")
 *     if (kept === undefined) await store.put("map", makeMap())
 *
 * **Values** are strings or bytes (`Uint8Array`), up to the cap.
 *
 * **Per cart, per build.** `store` reads only what this build of the cart
 * put: a new build starts empty, so a cart never reads an older build's data.
 * `store.acrossBuilds` is the same store shared by every build of the cart,
 * only for keys that already name their content (a hash of what made it).
 * Both views share one cap. Each cart has its own store: on the web the
 * page's origin keeps it apart, and in a player its files sit under a folder
 * of the cart's own.
 *
 * **The cap.** `store.setCap(bytes)` (64 MB unless set): past it the least
 * recently used values are dropped to make room, and a value bigger than the
 * cap is not kept. The runtime's own caches (`.texture()`'s pictures) have
 * caps of their own, so a cart's store never pushes them out, nor they it.
 *
 * **Never throws, and may forget.** A full quota, a private window or a
 * player that cannot write reads as an empty store; `put` answers whether the
 * value was kept. Anything stored must be something the cart can make again.
 */
import { KeptCache, hostBackend, type CacheBackend, type KeptValue } from "./kept"

/** A cart's store's cap unless the cart sets one: 64 MB. */
export const STORE_CAP = 64 * 1024 * 1024

/** One view of the cart's store. */
export interface StoreView {
    /** The value kept under `key`, or undefined (never kept, dropped under the cap, or no storage here). */
    get(key: string): Promise<string | Uint8Array | undefined>
    /** Keeps `value` under `key` in place of any before it; whether it was kept. */
    put(key: string, value: string | Uint8Array): Promise<boolean>
    /** Drops the value under `key`, if there is one. */
    delete(key: string): Promise<void>
}

/** The cart's store: this build's view, the view every build shares, and the cap they share. */
export interface CartStore extends StoreView {
    /** The same store shared by every build of the cart: only for keys that already name their content (a hash of what made it). */
    readonly acrossBuilds: StoreView
    /** Bytes (a string counts its characters) the store keeps at most, both views together. */
    setCap(bytes: number): void
}

/** Which cart is running, and which build of it: the host says (`RuntimeOptions.cart`). */
export interface CartIdentity {
    /** The cart's id: its store's name. */
    id: string
    /** Its built bundle's hash: what a build-scoped key is under. Empty when the host does not know it. */
    build: string
}

/**
 * A host's identity for the cart it is about to start: the build is the hash
 * the host already has (a site knows its bundle's at publish) or else a hash
 * of the bundle's source, so a draft or a local edit is a build of its own.
 * The id is the site's id for the cart, else its name.
 */
export function cartIdentity(source: string, given: { build?: string, sid?: string, name?: string } = {}): CartIdentity {
    return { id: given.sid || given.name || "local", build: given.build || bundleHash(source) }
}

/** A 64-bit FNV-1a of the source's UTF-16 code units, as 16 hex digits: two lanes, about 4 ms a megabyte. */
export function bundleHash(source: string): string {
    let a = 0x811c9dc5, b = 0xcbf29ce4
    for (let i = 0; i < source.length; i++) {
        const c = source.charCodeAt(i)
        a = Math.imul(a ^ c, 0x01000193)
        b = Math.imul(b ^ c ^ (a >>> 15), 0x01000193)
    }
    return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0")
}

let identity: CartIdentity | null = null
let cache: KeptCache | null | undefined
let cap = STORE_CAP
/** A test's backend in place of the host's. */
let backendFor: ((id: string) => CacheBackend | undefined) | null = null

/** Called by the host when a cart starts. Carts have no reason to touch this. */
export function setCartIdentity(next: CartIdentity | null): void {
    identity = next
    cache = undefined
}

/** For tests: the storage a cart's store opens, in place of IndexedDB or the player's files. Null restores the host's. */
export function setStoreBackend(make: ((id: string) => CacheBackend | undefined) | null): void {
    backendFor = make
    cache = undefined
}

const safe = (s: string) => s.replace(/[^0-9A-Za-z._-]/g, "_")

function open(): KeptCache | null {
    if (cache !== undefined) return cache
    const id = identity?.id || "local"
    let backend: CacheBackend | undefined
    try {
        backend = backendFor ? backendFor(id) : hostBackend({ database: `oj-store:${id}`, folder: `oj-store/${safe(id)}` })
    } catch {
        backend = undefined
    }
    cache = backend === undefined ? null : new KeptCache(backend, { cap })
    return cache
}

function view(prefix: () => string | null): StoreView {
    return {
        async get(key) {
            const p = prefix()
            if (p === null) return undefined
            const v = await open()?.get(p + key)
            return v as KeptValue | undefined
        },
        async put(key, value) {
            const p = prefix()
            if (p === null || (typeof value !== "string" && !(value instanceof Uint8Array))) return false
            return await open()?.put(p + key, value) ?? false
        },
        async delete(key) {
            const p = prefix()
            if (p !== null) await open()?.delete(p + key)
        },
    }
}

// A build the host did not name reads as empty and keeps nothing: never another build's data.
const thisBuild = view(() => identity?.build ? `b:${identity.build}:` : null)

export const store: CartStore = {
    get: thisBuild.get,
    put: thisBuild.put,
    delete: thisBuild.delete,
    acrossBuilds: view(() => "a:"),
    setCap(bytes: number) {
        if (!(bytes > 0) || !Number.isFinite(bytes)) return
        cap = bytes
        cache?.setCap(bytes)
    },
}
