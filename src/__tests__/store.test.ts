import { describe, it, expect, afterEach } from "vitest"
import fs from "node:fs"
import path from "node:path"
import { makeTemp } from "../../cli/temp.mjs"
import { store, setCartIdentity, setStoreBackend, cartIdentity, STORE_CAP } from "../store"
import { fileName, filesBackend, fromBase64, toBase64, type CacheBackend, type KeptValue } from "../kept"
import { TexCache, hostBackend as texBackend } from "../tex/cache"

/** A backend in memory, as IndexedDB or the player's folder would hold it, that a store can open again. */
function memory(): CacheBackend & { entries: Map<string, KeptValue>, failing: boolean } {
    const entries = new Map<string, KeptValue>()
    const b = {
        entries,
        failing: false,
        async get(name: string) { if (b.failing) throw new Error("quota"); return entries.get(name) },
        async put(name: string, value: KeptValue) { if (b.failing) throw new Error("quota"); entries.set(name, value) },
        async delete(name: string) { if (b.failing) throw new Error("quota"); entries.delete(name) },
        async clear() { entries.clear() },
    }
    return b
}

/** The cart starts again (a reload): the store's index is read afresh from the same backend. */
function start(id: string, build: string, backend: CacheBackend | undefined, runtime = "1.16.0") {
    setStoreBackend(() => backend)
    setCartIdentity({ id, build }, runtime)
}

afterEach(() => {
    setStoreBackend(null)
    setCartIdentity(null)
    store.setCap(STORE_CAP)
    delete (globalThis as any).indexedDB
    delete (globalThis as any).CS
})

describe("cart store", () => {
    it("gives back a string and bytes after a reload", async () => {
        const b = memory()
        start("cart", "b1", b)
        expect(await store.put("text", "hello")).toBe(true)
        expect(await store.put("bytes", new Uint8Array([1, 2, 3, 250]))).toBe(true)
        start("cart", "b1", b)
        expect(await store.get("text")).toBe("hello")
        expect(Array.from(await store.get("bytes") as Uint8Array)).toEqual([1, 2, 3, 250])
        expect(await store.get("never")).toBeUndefined()
        await store.delete("text")
        expect(await store.get("text")).toBeUndefined()
    })

    it("reads only its own build's keys; acrossBuilds is shared by every build", async () => {
        const b = memory()
        start("cart", "b1", b)
        await store.put("map", "built by b1")
        await store.acrossBuilds.put("nav:9f2c", "content-addressed")
        start("cart", "b2", b)
        expect(await store.get("map")).toBeUndefined()
        expect(await store.acrossBuilds.get("nav:9f2c")).toBe("content-addressed")
    })

    it("keeps nothing build-scoped when the host names no build", async () => {
        const b = memory()
        start("cart", "", b)
        expect(await store.put("map", "x")).toBe(false)
        expect(await store.get("map")).toBeUndefined()
        expect(await store.acrossBuilds.put("k", "x")).toBe(true)
    })

    it("drops the least recently used past the cap, and keeps nothing bigger than it", async () => {
        const b = memory()
        start("cart", "b1", b)
        store.setCap(100)
        await store.put("a", "a".repeat(40))
        await store.put("b", "b".repeat(40))
        await store.get("a")                          // a is now the most recent
        await store.put("c", new Uint8Array(40))      // 120 > 100: b goes
        expect(await store.get("b")).toBeUndefined()
        expect(await store.get("a")).toBe("a".repeat(40))
        expect((await store.get("c") as Uint8Array).byteLength).toBe(40)
        expect(await store.put("huge", "x".repeat(101))).toBe(false)
        expect(await store.get("a")).toBe("a".repeat(40))
    })

    it("reads a failing storage as empty and never throws", async () => {
        const b = memory()
        start("cart", "b1", b)
        await store.put("k", "v")
        b.failing = true
        start("cart", "b1", b)
        expect(await store.get("k")).toBeUndefined()
        expect(await store.put("k", "v2")).toBe(false)
        await expect(store.delete("k")).resolves.toBeUndefined()
        // No storage at all on this host.
        start("cart", "b1", undefined)
        expect(await store.get("k")).toBeUndefined()
        expect(await store.put("k", "v")).toBe(false)
    })

    it("refuses a value that is neither a string nor bytes", async () => {
        start("cart", "b1", memory())
        expect(await store.put("k", 42 as unknown as string)).toBe(false)
        expect(await store.put("k", [1, 2] as unknown as Uint8Array)).toBe(false)
    })
})

/** IndexedDB in memory: databases by name, each one store of named values, as much of the API as kept.ts uses. */
function fakeIndexedDB() {
    const dbs = new Map<string, Map<string, unknown>>()
    const later = (f: () => void) => queueMicrotask(f)
    return {
        dbs,
        open(name: string) {
            const req: any = {}
            later(() => {
                let data = dbs.get(name)
                const fresh = data === undefined
                if (fresh) { data = new Map(); dbs.set(name, data) }
                const db = {
                    createObjectStore() { /* one store a database here */ },
                    transaction() {
                        const tx: any = {}
                        tx.objectStore = () => ({
                            get: (k: string) => { const r: any = { result: data!.get(k) }; later(() => tx.oncomplete?.()); return r },
                            put: (v: unknown, k: string) => { data!.set(k, v instanceof Uint8Array ? v.slice() : v); const r: any = {}; later(() => tx.oncomplete?.()); return r },
                            delete: (k: string) => { data!.delete(k); const r: any = {}; later(() => tx.oncomplete?.()); return r },
                            clear: () => { data!.clear(); const r: any = {}; later(() => tx.oncomplete?.()); return r },
                        })
                        return tx
                    },
                }
                req.result = db
                if (fresh) req.onupgradeneeded?.()
                req.onsuccess?.()
            })
            return req
        },
    }
}

describe("a new runtime", () => {
    it("starts both views empty, since its random numbers and navmeshes may differ", async () => {
        const b = memory()
        start("cart", "b1", b, "1.16.0")
        await store.put("nav", "old tiles")
        await store.acrossBuilds.put("map:9f2c", "old map")
        start("cart", "b1", b, "1.17.0")
        expect(await store.get("nav")).toBeUndefined()
        expect(await store.acrossBuilds.get("map:9f2c")).toBeUndefined()
        start("cart", "b1", b, "1.16.0")
        expect(await store.get("nav")).toBe("old tiles")
    })
})

describe("cart identity", () => {
    it("is the site's id, else the cart's name, and its build is the bundle's hash", () => {
        expect(cartIdentity("src", { sid: "s1", name: "demo" }).id).toBe("s1")
        const local = cartIdentity("export default 1", { name: "demo" })
        expect(local.id).toBe("demo")
        expect(local.build).toMatch(/^[0-9a-f]{16}$/)
        expect(cartIdentity("export default 1").build).toBe(local.build)
        expect(cartIdentity("export default 2").build).not.toBe(local.build)
        expect(cartIdentity("x").id).toBe("local")
    })
})

describe("a cart's cap", () => {
    it("is the default again when the next cart starts", async () => {
        const kept = new Map<string, KeptValue>()
        setStoreBackend(() => ({ get: async (n) => kept.get(n), put: async (n, v) => { kept.set(n, v) }, delete: async (n) => { kept.delete(n) }, clear: async () => kept.clear() }))
        setCartIdentity({ id: "first", build: "b" })
        store.setCap(10)
        setCartIdentity({ id: "second", build: "b" })
        expect(await store.put("big", "x".repeat(1000))).toBe(true)
    })
})

describe("file names", () => {
    it("never makes two names one file, case included", () => {
        const names = ["map-1", "map_1", "map:1", "Map", "map", "MAP", "m\u00e4p", "../up", "a/b", "", "-0041", "A"]
        const files = names.map(fileName)
        expect(new Set(files).size).toBe(names.length)
        expect(new Set(files.map((f) => f.toLowerCase())).size).toBe(names.length)
        for (const f of files) expect(f).toMatch(/^[0-9a-z_-]*$/)
    })

    it("keeps the names the pictures always had", () => {
        expect(fileName("p:1:0a1b2c3d4e5f6a7b")).toBe("p_1_0a1b2c3d4e5f6a7b")
        expect(fileName("index")).toBe("index")
    })

    it("hashes a long name into a short one, still apart from its neighbours", () => {
        const long = "k".repeat(300)
        expect(fileName(long).length).toBeLessThanOrEqual(120)
        expect(fileName(long)).not.toBe(fileName(long + "k"))
    })
})

describe("namespaces", () => {
    it("keep the pictures and a cart's store apart: filling one never evicts the other", async () => {
        const idb = fakeIndexedDB()
        ;(globalThis as any).indexedDB = idb
        const pictures = new TexCache(texBackend()!, { cap: 100 })
        await pictures.put("pic", "p".repeat(60))
        setCartIdentity({ id: "cart", build: "b1" })
        store.setCap(100)
        for (let i = 0; i < 5; i++) await store.put(`k${i}`, "s".repeat(60))
        expect(await pictures.get("pic")).toBe("p".repeat(60))
        expect([...idb.dbs.keys()].sort()).toEqual(["oj-store:cart", "oj-tex-cache"])
        expect(await store.get("k4")).toBe("s".repeat(60))
        expect(await store.get("k0")).toBeUndefined()
    })

    it("gives each cart its own store", async () => {
        ;(globalThis as any).indexedDB = fakeIndexedDB()
        setCartIdentity({ id: "one", build: "b" })
        await store.put("k", "one's")
        setCartIdentity({ id: "two", build: "b" })
        expect(await store.get("k")).toBeUndefined()
        setCartIdentity({ id: "one", build: "b" })
        expect(await store.get("k")).toBe("one's")
    })
})

describe("the player's files", () => {
    it("writes a string as text and bytes through base64, and reads both back", async () => {
        const dir = makeTemp("oj-store-")
        try {
            // C#'s File, Directory and Convert as the player's bridge offers them, over Node's.
            ;(globalThis as any).CS = {
                System: {
                    IO: {
                        File: {
                            Exists: (p: string) => fs.existsSync(p),
                            ReadAllText: (p: string) => fs.readFileSync(p, "utf8"),
                            WriteAllText: (p: string, t: string) => fs.writeFileSync(p, t),
                            ReadAllBytes: (p: string) => fs.readFileSync(p),
                            WriteAllBytes: (p: string, b: Buffer) => fs.writeFileSync(p, b),
                            Delete: (p: string) => fs.unlinkSync(p),
                        },
                        Directory: {
                            CreateDirectory: (p: string) => fs.mkdirSync(p, { recursive: true }),
                            Exists: (p: string) => fs.existsSync(p),
                            Delete: (p: string) => fs.rmSync(p, { recursive: true }),
                        },
                    },
                    Convert: {
                        ToBase64String: (b: Buffer) => b.toString("base64"),
                        FromBase64String: (s: string) => Buffer.from(s, "base64"),
                    },
                },
            }
            const files = filesBackend(path.join(dir, "oj-store", "cart"))
            const bytes = Uint8Array.from({ length: 1000 }, (_, i) => (i * 37) & 255)
            await files.put("p:b:x:nav", bytes)
            await files.put("p:text", "a string")
            expect(Array.from(await files.get("p:b:x:nav") as Uint8Array)).toEqual(Array.from(bytes))
            expect(await files.get("p:text")).toBe("a string")
            // A key written again as the other kind leaves one file, not two.
            await files.put("p:text", new Uint8Array([7]))
            expect(Array.from(await files.get("p:text") as Uint8Array)).toEqual([7])
            await files.delete("p:text")
            expect(await files.get("p:text")).toBeUndefined()
        } finally {
            fs.rmSync(dir, { recursive: true, force: true })
        }
    })

    it("base64 round-trips every length and byte", () => {
        for (const n of [0, 1, 2, 3, 4, 5, 255, 256, 3 * 16384 + 1]) {
            const b = Uint8Array.from({ length: n }, (_, i) => (i * 131 + n) & 255)
            const t = toBase64(b)
            expect(t).toBe(Buffer.from(b).toString("base64"))
            expect(Array.from(fromBase64(t))).toEqual(Array.from(b))
        }
    })
})
