/**
 * A cache across loads for what `.texture()` bakes (proposal 4.5): the second
 * load of a cart hands back the picture the first one drew, with no passes.
 *
 * **The key is the recipe.** A node's id hashes its op, size, tiling,
 * resolved parameters and its inputs' ids, so with the kernels' version it
 * cannot name a stale picture: one changed seed is another key, and a runtime
 * whose kernels draw other pixels asks with another version. A graph reading
 * `tex.pixels` has no key, since its bytes are not in its id.
 *
 * **What is stored** is the kept texture's bytes, 8-bit sRGB RGBA, row 0 at
 * the top, as base64 (what OneJS's `KeptTexture.StoredBytes` hands over and
 * `KeptTexture.Upload` takes back), so a picture crosses between JS and C#
 * as one string either way. About 1.4 MB at 512.
 *
 * **Where.** IndexedDB on the game's own origin where there is one (the
 * web), else files under the player's `persistentDataPath`. The least
 * recently used past `CACHE_CAP` is dropped. An index record holds each
 * picture's size and when it was last used, so nothing is read to evict.
 *
 * A storage that fails (a full quota, a private window) is an empty one:
 * nothing here throws, and a miss costs only the draw that would have
 * happened anyway.
 *
 * The storage itself is shared (kept.ts): pictures are one namespace, the
 * cart's `store` another, each with its own cap, so neither evicts the other.
 */
import type { Node } from "./graph"
import { topological } from "./graph"
import { TEX_KERNELS } from "./kernels"
import { KeptCache, hostBackend as keptBackend, indexedDBBackend as keptIndexedDB, type CacheBackend, type Namespace } from "../kept"

export { filesBackend, type CacheBackend } from "../kept"

/** Stored characters past which the least recently used picture is dropped: 64 MB. */
export const CACHE_CAP = 64 * 1024 * 1024

/** The pictures' namespace: the database, store and folder they always had, so a cache from before is still read. */
export const TEX_NAMESPACE: Namespace = { database: "oj-tex-cache", store: "pictures", folder: "oj-tex-cache" }

/** The key a node's picture is kept under, or none when the graph reads `tex.pixels`. */
export function cacheKey(node: Node, kernels: number = TEX_KERNELS): string | undefined {
    if (topological(node).some((n) => n.texture !== undefined)) return undefined
    return `${kernels}:${node.id}`
}

export interface TexCacheOptions {
    /** Stored characters to keep at most. Default `CACHE_CAP`. */
    cap?: number
}

/** The pictures' namespace: base64 strings by recipe key, least recently used dropped past the cap. */
export class TexCache {
    private readonly kept: KeptCache

    constructor(backend: CacheBackend, { cap = CACHE_CAP }: TexCacheOptions = {}) {
        this.kept = new KeptCache(backend, { cap })
    }

    /** Stored characters the index counts, once it has been read. */
    get size(): number {
        return this.kept.size
    }

    /** The picture kept under `key`, or undefined. */
    async get(key: string): Promise<string | undefined> {
        const v = await this.kept.get(key)
        return typeof v === "string" ? v : undefined
    }

    /** Keeps `value` under `key`, dropping the least recently used to fit. A value past the cap is not kept. */
    async put(key: string, value: string): Promise<void> {
        await this.kept.put(key, value)
    }

    /** Drops every kept picture. */
    clear(): Promise<void> {
        return this.kept.clear()
    }
}

/** IndexedDB on this origin, the pictures' database by default. */
export const indexedDBBackend = (idb: unknown, database = TEX_NAMESPACE.database): CacheBackend => keptIndexedDB(idb, database, TEX_NAMESPACE.store)

/** This host's storage for pictures: IndexedDB on the web, the player's folder elsewhere, or none. */
export const hostBackend = (): CacheBackend | undefined => keptBackend(TEX_NAMESPACE)
