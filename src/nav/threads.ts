/**
 * Threads for a tiled nav's tiles: Recast's builds off the main thread, in workers that run the same module from the
 * same compiled bytes (tile-worker.ts), so a tile comes back the same bytes it would have been built as here.
 *
 * Where the host has workers (a browser: the Play container on the web), the pool starts by itself the first time a
 * tiled nav is made, from the module this page compiled (wasmModuleOf) and the worker's script, which ships beside
 * the module. Where it has none (OneJS's QuickJS, workerd), or the module was linked natively, there is no pool and
 * every tile is built on the main thread, as before. A host or a test can hand one over (setNavThreads), or turn
 * them off (setNavThreads(null)).
 *
 * The pool only builds. Which tiles, in what order, and every change to the navmesh stay with the nav (tiled.ts), on
 * the main thread, in the order it would have built them: that is what keeps the navmesh the same.
 *
 * WHAT "THE SAME" PROMISES
 * The navmesh, byte for byte (exportTiles), is the one a run without threads builds when it takes up the same stale
 * tiles at the same updates: a tile is read when an update takes it up, built on a thread, and put in at a later
 * update, after every tile taken up before it. A tile not back when it is wanted (update(Infinity)), on a lost
 * thread, or whose build failed there, is built on the main thread from the same inputs. Since an update with
 * threads takes up tiles without building them, it takes up more of them in its time than one without: a world
 * edited while tiles are pending can see the edit in a different set of tiles, as it would with another budget.
 *
 * WHAT GAINS
 * Only budgeted updates (`update(ms)`, the world's per-frame budget, and `nav.build()`). `update(Infinity)` builds
 * every tile on the main thread, at once, as before, and a tiled nav's first build when made (buildTiledNav) is one.
 */

import { wasmFolderUrl, wasmModuleOf } from "../wasm"
import type { NavArea, NavSolid, RcConfigFields } from "./nav"
import { TILE_WORKER_FILE } from "./tile-worker.version"

// Type-level redeclaration only, so dynamic host globals typecheck.
// eslint-disable-next-line no-shadow-restricted-names
declare const globalThis: any

/** One thread, as a host makes it: messages in, messages out. */
export interface NavThread {
    post(message: unknown, transfer?: unknown[]): void
    /** Messages from the thread; an error the thread itself failed with comes as { t: "failed", error }. */
    listen(on: (message: any) => void): void
    terminate(): void
}

/** How a host makes threads: the worker's script is its business; the pool posts it the Recast module first. */
export interface NavThreadHost {
    /** How many threads to keep. */
    count: number
    spawn(): NavThread | Promise<NavThread>
}

/** One tile to build, everything the build reads. */
export interface TileJob {
    x: number
    z: number
    maxPolys: number
    verts: Float32Array
    tris: Int32Array
    bmin: [number, number, number]
    bmax: [number, number, number]
    solids: NavSolid[]
    areas: NavArea[]
}

/** A tile built: its Detour data, or null when it holds no polygon; or why it was not built. */
export type TileResult = { bytes: Uint8Array | null } | { error: string }

/** The most threads a pool keeps, whatever the machine: a page's tiles are a few seconds of Recast, and each thread holds its own Recast's memory. */
export const NAV_THREADS_MAX = 4

let handed: NavThreadHost | null | undefined
let pool: Promise<NavPool | null> | null = null

/** Hands the tiled navs made after this a host's threads, or null for none: every tile on the main thread. Undefined goes back to the host's own. */
export function setNavThreads(host: NavThreadHost | null | undefined): void {
    handed = host
    const old = pool
    pool = null
    old?.then((p) => p?.close(), () => {})
}

/** The pool, started the first time it is asked for; null where there are no threads. Never rejects. */
export function navPool(): Promise<NavPool | null> {
    pool ??= startPool().catch((e) => {
        console.warn(`[oj] world.nav: no threads for the tiles (${e instanceof Error ? e.message : String(e)}); they are built on the main thread`)
        return null
    })
    return pool
}

async function startPool(): Promise<NavPool | null> {
    const host = handed === undefined ? await webThreads() : handed
    if (host === null) return null
    const module = wasmModuleOf("recast")
    if (module === null) return null
    const count = Math.max(1, Math.min(NAV_THREADS_MAX, Math.floor(host.count)))
    const threads = await Promise.all(Array.from({ length: count }, () => host.spawn()))
    return new NavPool(threads, module)
}

/** How long the worker's script may take to come; past it, there are no threads and every tile is built here. */
const SCRIPT_TIMEOUT_MS = 15_000

function within<T>(ms: number, why: string, p: Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = globalThis.setTimeout(() => reject(new Error(why)), ms)
        p.then((v) => { globalThis.clearTimeout(timer); resolve(v) }, (e) => { globalThis.clearTimeout(timer); reject(e) })
    })
}

/** A browser's workers, from the script beside the module; null where there are none. */
async function webThreads(): Promise<NavThreadHost | null> {
    const W = globalThis.Worker, URL_ = globalThis.URL, Blob_ = globalThis.Blob
    if (typeof W !== "function" || typeof URL_?.createObjectURL !== "function" || typeof Blob_ !== "function") return null
    if (wasmModuleOf("recast") === null) return null
    const url = wasmFolderUrl(TILE_WORKER_FILE)
    if (url === null) return null
    // From the page's own bytes, as a blob: the worker's script may live on another origin (a store), and a page may start workers from blob: (the container's CSP).
    const text = await within(SCRIPT_TIMEOUT_MS, `${url} did not answer in ${SCRIPT_TIMEOUT_MS / 1000} s`, (async () => {
        const response = await globalThis.fetch(url)
        if (!response.ok) throw new Error(`${url} answered ${response.status}`)
        return await response.text() as string
    })())
    const blobUrl = URL_.createObjectURL(new Blob_([text], { type: "text/javascript" }))
    const cores = typeof globalThis.navigator?.hardwareConcurrency === "number" ? globalThis.navigator.hardwareConcurrency : 4
    return {
        // Two cores left to the page: its main thread and the engine's.
        count: Math.max(1, cores - 2),
        spawn(): NavThread {
            const w = new W(blobUrl)
            return {
                post: (m, transfer) => w.postMessage(m, transfer ?? []),
                listen: (on) => {
                    w.onmessage = (e: { data: unknown }) => on(e.data)
                    w.onerror = (e: { message?: string, preventDefault?: () => void }) => { e.preventDefault?.(); on({ t: "failed", error: e.message ?? "the worker failed" }) }
                },
                terminate: () => w.terminate(),
            }
        },
    }
}

interface Pending {
    job: number
    done: (result: TileResult | null) => void
}

interface Worker_ {
    thread: NavThread
    ready: boolean
    dead: boolean
    jobs: Map<number, Pending>
}

/** Workers, each with its Recast, given each nav's config once and its tiles one by one. */
export class NavPool {
    private readonly workers: Worker_[]
    private readonly configs = new Map<number, RcConfigFields>()
    private nextNav = 1
    private nextJob = 1
    private closed = false
    /** Called once each time a tile comes back or is lost. */
    private readonly arrivals = new Set<() => void>()

    constructor(threads: NavThread[], module: unknown) {
        this.workers = threads.map((thread) => {
            const w: Worker_ = { thread, ready: false, dead: false, jobs: new Map() }
            thread.listen((m) => this.heard(w, m))
            thread.post({ t: "init", module })
            return w
        })
    }

    /** Threads alive. */
    get threads(): number { return this.workers.filter((w) => !w.dead).length }

    /** A nav's config, sent to every thread before its first tile; the id its tiles are sent under. */
    addNav(config: RcConfigFields): number {
        const id = this.nextNav++
        this.configs.set(id, config)
        for (const w of this.workers) if (!w.dead) w.thread.post({ t: "nav", nav: id, config })
        return id
    }

    dropNav(id: number): void {
        if (!this.configs.delete(id)) return
        for (const w of this.workers) if (!w.dead) w.thread.post({ t: "drop", nav: id })
    }

    /** Sends a tile to the least busy thread; false when no thread is alive (build it here). `done` is called once. */
    build(nav: number, tile: TileJob, done: (result: TileResult | null) => void): boolean {
        if (this.closed) return false
        let best: Worker_ | null = null
        for (const w of this.workers) if (!w.dead && (best === null || w.jobs.size < best.jobs.size)) best = w
        if (best === null) return false
        const job = this.nextJob++
        best.jobs.set(job, { job, done })
        // Copied, not transferred: the nav keeps its inputs until the tile is in, to build it here if the thread is lost.
        best.thread.post({ t: "tile", nav, job, ...tile })
        return true
    }

    /** Tiles sent and not yet back. */
    get busy(): number {
        let n = 0
        for (const w of this.workers) n += w.jobs.size
        return n
    }

    /** Resolves when the next tile comes back (or a thread is lost); at once when none is out. */
    arrival(): Promise<void> {
        if (this.busy === 0) return Promise.resolve()
        return new Promise((resolve) => {
            const once = () => { this.arrivals.delete(once); resolve() }
            this.arrivals.add(once)
        })
    }

    close(): void {
        if (this.closed) return
        this.closed = true
        for (const w of this.workers) this.lose(w, null)
    }

    private heard(w: Worker_, m: any): void {
        if (m === null || typeof m !== "object") return
        if (m.t === "ready") { w.ready = true; return }
        if (m.t === "failed") {
            console.warn(`[oj] world.nav: a tile thread failed (${m.error}); its tiles are built on the main thread`)
            this.lose(w, null)
            return
        }
        if (m.t !== "tile") return
        const p = w.jobs.get(m.job)
        if (p === undefined) return
        w.jobs.delete(m.job)
        p.done(typeof m.error === "string" ? { error: m.error } : { bytes: m.bytes instanceof Uint8Array ? m.bytes : null })
        this.arrived()
    }

    /** A thread gone: each tile it held is answered null, for the nav to build here. */
    private lose(w: Worker_, _why: string | null): void {
        if (w.dead) return
        w.dead = true
        const jobs = [...w.jobs.values()]
        w.jobs.clear()
        try { w.thread.terminate() } catch { /* already gone */ }
        for (const p of jobs) p.done(null)
        if (jobs.length > 0) this.arrived()
    }

    private arrived(): void {
        for (const f of [...this.arrivals]) f()
    }
}
