// Tiles built off the main thread (threads.ts, tile-worker.ts): the navmesh is the one the main thread builds, byte
// for byte, however the builds come back. Node's worker_threads run the shipped worker script itself.

import fs from "node:fs"
import path from "node:path"
import { Worker } from "node:worker_threads"
import * as esbuild from "esbuild"
import { setWasmModule } from "../../wasm"
import { RAPIER_VERSION } from "../../physics3d/rapier.version"
import { RECAST_VERSION } from "../recast.version"
import { createWorld, type World } from "../../physics3d/world"
import { navClock, type TiledNav } from "../tiled"
import { navPool, setNavThreads, type NavThreadHost } from "../threads"
import { TILE_WORKER_FILE, TILE_WORKER_SHA256, TILE_WORKER_SOURCES } from "../tile-worker.version"
import { hill, hills } from "./hills"
// @ts-expect-error a plain .mjs beside the build script
import { sourcesHash } from "../../../scripts/nav-worker-sources.mjs"
import { createHash } from "node:crypto"

const WA = (globalThis as any).WebAssembly
const ROOT = path.resolve(import.meta.dirname, "../../..")
const assets = path.join(ROOT, "assets/@ojplay/wasm")

beforeAll(() => {
    setWasmModule("rapier3d", new WA.Module(fs.readFileSync(path.join(assets, `rapier3d-${RAPIER_VERSION}.wasm`))))
    setWasmModule("recast", new WA.Module(fs.readFileSync(path.join(assets, `recast-${RECAST_VERSION}.wasm`))))
})

afterEach(() => {
    setNavThreads(undefined)
    navClock.now = () => performance.now()
})

/** What the threads were sent, and a way to lose one mid-build. */
interface Seen { tiles: number, lose: (() => void)[], /** Tiles answered as failed builds, the next this many. */ fail?: number }

/** worker_threads running the shipped script, with the browser's self.onmessage and self.postMessage. */
function nodeThreads(count: number, seen: Seen): NavThreadHost {
    const file = path.join(assets, TILE_WORKER_FILE)
    const code = `const { parentPort } = require("node:worker_threads"); const fs = require("node:fs"); const vm = require("node:vm");
        globalThis.self = globalThis
        self.postMessage = (m, t) => parentPort.postMessage(m, t)
        parentPort.on("message", (data) => self.onmessage && self.onmessage({ data }))
        vm.runInThisContext(fs.readFileSync(${JSON.stringify(file)}, "utf8"), { filename: ${JSON.stringify(file)} })`
    return {
        count,
        spawn() {
            const w = new Worker(code, { eval: true })
            w.unref()
            let on: (m: any) => void = () => {}
            seen.lose.push(() => on({ t: "failed", error: "lost on purpose" }))
            return {
                post: (m: any, transfer) => { if (m.t === "tile") seen.tiles++; w.postMessage(m, transfer as any) },
                listen: (f) => {
                    on = f
                    w.on("message", (m: any) => f(m?.t === "tile" && (seen.fail ?? 0) > 0 && seen.fail!-- > 0 ? { t: "tile", job: m.job, error: "a build that failed on purpose" } : m))
                    w.on("error", (e) => f({ t: "failed", error: String(e) }))
                },
                terminate: () => { void w.terminate() },
            }
        },
    }
}

const AGENT = { radius: 0.4, height: 1.8, stepHeight: 0.6, slope: 45, cell: 0.25, tile: 16, budget: 0 }
const CHUNK = 64, N = 33

/** Hills 3 by 3 chunks, huts standing on them and a yawed shed: solids among the floor. Made after the nav, so its tiles are stale. */
function land(w: World): { huts: { destroy(): void }[] } {
    for (let cx = 0; cx < 3; cx++) for (let cz = 0; cz < 3; cz++) w.heightfield({ at: [cx * CHUNK, 0, cz * CHUNK], size: [CHUNK, CHUNK], heights: hills(cx * CHUNK, cz * CHUNK, N) })
    const huts = []
    for (const [x, z] of [[40, 40], [100, 30], [150, 150], [70, 120]] as const) huts.push(w.box({ at: [x, hill(x, z) + 2, z], size: [8, 4, 8] }))
    w.box({ at: [90, hill(90, 80) + 2, 80], size: [6, 4, 10], rotation: { yaw: 20 } })
    return { huts }
}

/** The edits made part way: a hut gone, a new one, an area marked and a block. */
function edit(w: World, nav: TiledNav, huts: { destroy(): void }[]): void {
    huts[1]!.destroy()
    w.box({ at: [120, hill(120, 100) + 2, 100], size: [12, 4, 6] })
    nav.mark({ at: [60, hill(60, 60), 60], size: [10, 4, 10], area: "mud" })
    nav.block({ at: [30, hill(30, 150), 150], size: [4, 4, 4] })
}

async function navOver(threads: NavThreadHost | null): Promise<{ w: World, nav: TiledNav, huts: { destroy(): void }[] }> {
    setNavThreads(threads)
    const w = await createWorld()
    const nav = await w.nav(AGENT) as TiledNav
    // The nav joins the pool when it is up, before anything that waits on it after.
    await navPool()
    const { huts } = land(w)
    return { w, nav, huts }
}

/** Every tile in, without holding the main thread. */
const finish = (nav: TiledNav) => nav.build()

/** Stale tiles, the world's changes read first (pending settles them). */
const staleOf = (nav: TiledNav) => { void nav.pending; return (nav as any).stale.size as number }

/** n stale tiles taken up on the main thread, exactly: the budget counted in clock reads (one a tile after the first). */
function updateTiles(nav: TiledNav, n: number): void {
    let t = 0
    navClock.now = () => t++
    nav.update(n)
    navClock.now = () => performance.now()
}

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && createHash("sha256").update(a).digest("hex") === createHash("sha256").update(b).digest("hex")

describe("a tiled nav's tiles on threads", () => {
    it("builds the navmesh the main thread builds, byte for byte", async () => {
        const here = await navOver(null)
        while (here.nav.pending > 0) here.nav.update(Infinity)
        const seen: Seen = { tiles: 0, lose: [] }
        const there = await navOver(nodeThreads(3, seen))
        const tiles = here.nav.pending
        await finish(there.nav)
        expect(seen.tiles).toBeGreaterThan(100)
        expect(there.nav.pending).toBe(0)
        expect(there.nav.tiles).toBe(here.nav.tiles)
        expect(same(there.nav.exportTiles(), here.nav.exportTiles())).toBe(true)
        expect(tiles).toBe(0)
        here.w.dispose(); there.w.dispose()
    }, 120_000)

    it("keeps the order when the world changes while tiles are out", async () => {
        const seen: Seen = { tiles: 0, lose: [] }
        const there = await navOver(nodeThreads(3, seen))
        const before = staleOf(there.nav)
        there.nav.update(1e9)
        // Some tiles out and not back: the edit lands between them and the rest.
        expect(there.nav.pending).toBeGreaterThan(staleOf(there.nav))
        const taken = before - staleOf(there.nav)
        edit(there.w, there.nav, there.huts)
        await finish(there.nav)

        const here = await navOver(null)
        expect(staleOf(here.nav)).toBe(before)
        updateTiles(here.nav, taken)
        expect(staleOf(here.nav)).toBe(before - taken)
        edit(here.w, here.nav, here.huts)
        while (here.nav.pending > 0) here.nav.update(Infinity)

        expect(seen.tiles).toBeGreaterThan(0)
        expect(same(there.nav.exportTiles(), here.nav.exportTiles())).toBe(true)
        here.w.dispose(); there.w.dispose()
    }, 120_000)

    it("counts the tiles out on threads as pending, update(0) included", async () => {
        const seen: Seen = { tiles: 0, lose: [] }
        const there = await navOver(nodeThreads(2, seen))
        const all = there.nav.pending
        there.nav.update(1e9)
        expect(seen.tiles).toBeGreaterThan(0)
        expect(there.nav.update(0)).toBe(there.nav.pending)
        expect(there.nav.pending).toBeGreaterThan(staleOf(there.nav))
        expect(there.nav.pending).toBeLessThanOrEqual(all)
        await there.nav.build()
        expect(there.nav.update(0)).toBe(0)
        there.w.dispose()
    }, 120_000)

    it("builds every tile with build() where there are no threads, as update(Infinity) does", async () => {
        const a = await navOver(null), b = await navOver(null)
        await a.nav.build()
        while (b.nav.pending > 0) b.nav.update(Infinity)
        expect(same(a.nav.exportTiles(), b.nav.exportTiles())).toBe(true)
        a.w.dispose(); b.w.dispose()
    }, 120_000)

    it("puts in what is out at an update(Infinity), built here when not back, in order", async () => {
        const seen: Seen = { tiles: 0, lose: [] }
        const there = await navOver(nodeThreads(2, seen))
        there.nav.update(1e9)
        expect(seen.tiles).toBeGreaterThan(0)
        while (there.nav.pending > 0) there.nav.update(Infinity)
        const here = await navOver(null)
        while (here.nav.pending > 0) here.nav.update(Infinity)
        expect(same(there.nav.exportTiles(), here.nav.exportTiles())).toBe(true)
        here.w.dispose(); there.w.dispose()
    }, 120_000)

    it("builds a lost thread's tiles here, and the navmesh is the same", async () => {
        const seen: Seen = { tiles: 0, lose: [] }
        const there = await navOver(nodeThreads(2, seen))
        there.nav.update(1e9)
        seen.lose[0]!()
        await finish(there.nav)
        const here = await navOver(null)
        while (here.nav.pending > 0) here.nav.update(Infinity)
        expect(same(there.nav.exportTiles(), here.nav.exportTiles())).toBe(true)
        here.w.dispose(); there.w.dispose()
    }, 120_000)

    it("builds here a tile whose build failed on its thread, and the navmesh is the same", async () => {
        const seen: Seen = { tiles: 0, lose: [], fail: 5 }
        const there = await navOver(nodeThreads(2, seen))
        await finish(there.nav)
        expect(seen.fail).toBe(0)
        const here = await navOver(null)
        while (here.nav.pending > 0) here.nav.update(Infinity)
        expect(same(there.nav.exportTiles(), here.nav.exportTiles())).toBe(true)
        here.w.dispose(); there.w.dispose()
    }, 120_000)

    it("ships a worker script built from the sources as they are (node scripts/build-nav-worker.mjs)", async () => {
        const file = path.join(assets, TILE_WORKER_FILE)
        expect(createHash("sha256").update(fs.readFileSync(file)).digest("hex")).toBe(TILE_WORKER_SHA256)
        expect(fs.readdirSync(assets).filter((f) => f.startsWith("recast-tiles-"))).toEqual([TILE_WORKER_FILE])
        const result = await esbuild.build({ entryPoints: [path.join(ROOT, "src/nav/tile-worker.ts")], bundle: true, format: "iife", platform: "browser", write: false, metafile: true, logLevel: "silent" })
        expect(sourcesHash(ROOT, Object.keys(result.metafile.inputs))).toBe(TILE_WORKER_SOURCES)
    })
})
