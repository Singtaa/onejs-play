// floorSample and floorError (onejs-play #15): the detail mesh's sample distance and error in metres. A finer cell taken
// for steeper slopes multiplied the detail mesh's cost by about ten for the same floor (primoeden-three Mac 003, 29 Nov
// 2026: 6.3 s of a 29.4 s first boot at cell 0.25, 1.5 s with these held at cell 0.5's values). Recast's detail mesh
// crashes on a sample distance of 0 (memory access out of bounds), the value generateSoloNavMesh passes under 0.9 cells.
import fs from "node:fs"
import path from "node:path"
import { setWasmModule } from "../../wasm"
import { RAPIER_VERSION } from "../../physics3d/rapier.version"
import { RECAST_VERSION } from "../recast.version"
import { createWorld } from "../../physics3d/world"
import { buildNavTile, loadRecast, navConfig, type Recast } from "../nav"
import type { NavOptions } from "../types"
import { hill, hills } from "./hills"

const WA = (globalThis as any).WebAssembly
const assets = path.resolve(import.meta.dirname, "../../../assets/@ojplay/wasm")

beforeAll(() => {
    setWasmModule("rapier3d", new WA.Module(fs.readFileSync(path.join(assets, `rapier3d-${RAPIER_VERSION}.wasm`))))
    setWasmModule("recast", new WA.Module(fs.readFileSync(path.join(assets, `recast-${RECAST_VERSION}.wasm`))))
})

const SIZE = 32
const CELL = 0.25

/** The hills as triangles on a 1 m grid, SIZE metres square from the origin. */
function ground(): { verts: Float32Array, tris: Uint32Array, bmin: [number, number, number], bmax: [number, number, number] } {
    const n = SIZE + 1
    const verts = new Float32Array(n * n * 3)
    let lo = Infinity, hi = -Infinity
    for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) {
        const y = hill(x, z)
        verts.set([x, y, z], (x + z * n) * 3)
        lo = Math.min(lo, y); hi = Math.max(hi, y)
    }
    const tris: number[] = []
    for (let z = 0; z < SIZE; z++) for (let x = 0; x < SIZE; x++) {
        const a = x + z * n, b = a + 1, c = a + n, d = c + 1
        tris.push(a, c, b, b, c, d)
    }
    return { verts, tris: new Uint32Array(tris), bmin: [0, lo, 0], bmax: [SIZE, hi, SIZE] }
}

/** One solo tile over the hills, as Detour's bytes and the counts its header gives. */
function build(R: Recast, o: NavOptions) {
    const g = ground()
    const config = navConfig(R, CELL, { radius: 0.3, ...o })
    const grid = R.calcGridSize(g.bmin, g.bmax, CELL)
    config.width = grid.width
    config.height = grid.height
    const ctx = new R.RecastBuildContext()
    const settings = { sample: config.detailSampleDist as number, error: config.detailSampleMaxError as number }
    try {
        const data = buildNavTile(R, ctx, config, g.verts, g.tris, g.bmin, g.bmax, [], [], null)
        const navMesh = new R.NavMesh()
        if (!navMesh.initSolo(data)) throw new Error("Detour refused the tile")
        const tile = navMesh.getTile(0)
        const h = tile.header()!
        const bytes = new Uint8Array(tile.dataSize())
        for (let i = 0; i < bytes.length; i++) bytes[i] = tile.data(i)
        const out = { bytes, polys: h.polyCount(), verts: h.vertCount(), detailVerts: h.detailVertCount(), detailTris: h.detailTriCount(), settings }
        navMesh.destroy()
        return out
    } finally {
        R.Raw.destroy(config)
        ctx.destroy()
    }
}

/** Detour's tile layout: a 100 byte header, then 12 bytes a vertex and 32 a polygon, before links and the detail mesh. */
const polygonPart = (t: ReturnType<typeof build>) => t.bytes.slice(100, 100 + t.verts * 12 + t.polys * 32)

describe("floorSample and floorError", () => {
    it("default to six cells apart and half a cell of error, Recast's per-cell values", async () => {
        const R = await loadRecast()
        expect(build(R, {}).settings).toEqual({ sample: CELL * 6, error: CELL / 2 })
    })

    it("given as the defaults, build the same bytes as leaving them out", async () => {
        const R = await loadRecast()
        const a = build(R, {}), b = build(R, { floorSample: CELL * 6, floorError: CELL / 2 })
        expect(a.bytes.length).toBeGreaterThan(1000)
        expect(Buffer.from(b.bytes).equals(Buffer.from(a.bytes))).toBe(true)
    })

    it("change the detail mesh alone: the polygons and their corners stay byte for byte", async () => {
        const R = await loadRecast()
        const fine = build(R, {})
        const coarse = build(R, { floorSample: 3, floorError: 0.25 })
        expect(coarse.polys).toBe(fine.polys)
        expect(coarse.verts).toBe(fine.verts)
        expect(Buffer.from(polygonPart(coarse)).equals(Buffer.from(polygonPart(fine)))).toBe(true)
        // Measured further apart, the floor has fewer points between its corners.
        expect(coarse.detailVerts).toBeLessThan(fine.detailVerts)
        expect(coarse.detailTris).toBeLessThan(fine.detailTris)
    })

    it("hold a distance finer than 0.9 cells, Recast's least, at 0.9 cells, and never pass 0, which crashes Recast", async () => {
        const R = await loadRecast()
        expect(build(R, { floorSample: CELL * 0.9 }).settings.sample).toBeCloseTo(CELL * 0.9, 6)
        expect(build(R, { floorSample: CELL * 0.5 }).settings.sample).toBeCloseTo(CELL * 0.9, 6)
        expect(build(R, { floorSample: 1e-6 }).settings.sample).toBeCloseTo(CELL * 0.9, 6)
        const finest = build(R, { floorSample: 1e-6 }), fine = build(R, {})
        expect(finest.detailVerts).toBeGreaterThan(fine.detailVerts)
        // An error of 0 is a floor measured wherever it differs at all, which Recast takes.
        expect(build(R, { floorError: 0 }).detailVerts).toBeGreaterThanOrEqual(fine.detailVerts)
    })

    it("refuse what is not a distance", async () => {
        const R = await loadRecast()
        expect(() => build(R, { floorSample: -1 })).toThrow(/floorSample is metres/)
        expect(() => build(R, { floorSample: 0 })).toThrow(/floorSample is metres/)
        expect(() => build(R, { floorSample: NaN })).toThrow(/floorSample is metres/)
        expect(() => build(R, { floorError: -0.1 })).toThrow(/floorError is metres/)
        expect(() => build(R, { floorError: Infinity })).toThrow(/floorError is metres/)
    })

    it("reach a tiled world's nav, whose paths still cross the hills, and refuse kept tiles made with other values", async () => {
        const make = async (o: { floorSample?: number, floorError?: number, kept?: Uint8Array }) => {
            const w = await createWorld()
            w.heightfield({ at: [0, 0, 0], heights: hills(0, 0), size: [64, 64] })
            return { w, nav: await w.nav({ radius: 0.3, cell: CELL, tile: 16, budget: 0, ...o }) }
        }
        const fine = await make({}), coarse = await make({ floorSample: 3, floorError: 0.25 })
        const from: [number, number, number] = [4, hill(4, 4), 4], to: [number, number, number] = [60, hill(60, 58), 58]
        const a = fine.nav.path(from, to), b = coarse.nav.path(from, to)
        expect(a.length).toBeGreaterThan(0)
        expect(b.length).toBeGreaterThan(0)
        expect(Math.hypot(b.at(-1)![0] - to[0], b.at(-1)![2] - to[2])).toBeLessThan(0.5)
        // Every corner on the coarser floor is still near the ground's height.
        for (const p of b) expect(Math.abs(p[1] - hill(p[0], p[2]))).toBeLessThan(0.5)
        const again = await make({ kept: fine.nav.exportTiles(), floorSample: 3, floorError: 0.25 })
        expect(again.nav.kept!.tiles).toBe(0)
        expect(again.nav.kept!.why).toMatch(/detailSampleDist/)
        for (const m of [fine, coarse, again]) { m.nav.dispose(); m.w.dispose() }
    })
})
