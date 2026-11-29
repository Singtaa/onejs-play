// A tiled nav a server builds across its ticks: `later` builds nothing when made, `update(ms, near)` builds the floor
// nearest a place first, and `ready(box)` says when the floor under a place is built. PrimoEden's founding (primoeden-three
// Mac 003, 29 Nov 2026) built about 1,200 tiles inside one tick, 227 ms of its 2.5 s, before its walkers could path.
import fs from "node:fs"
import path from "node:path"
import { setWasmModule } from "../../wasm"
import { RAPIER_VERSION } from "../../physics3d/rapier.version"
import { RECAST_VERSION } from "../recast.version"
import { createWorld, type World } from "../../physics3d/world"
import type { TiledNav, TiledNavOptions } from "../types"
import type { Vec3 } from "../../models"
import { hill, hills } from "./hills"

const WA = (globalThis as any).WebAssembly
const assets = path.resolve(import.meta.dirname, "../../../assets/@ojplay/wasm")

beforeAll(() => {
    setWasmModule("rapier3d", new WA.Module(fs.readFileSync(path.join(assets, `rapier3d-${RAPIER_VERSION}.wasm`))))
    setWasmModule("recast", new WA.Module(fs.readFileSync(path.join(assets, `recast-${RECAST_VERSION}.wasm`))))
})

const TILE = 16
const at = (x: number, z: number): Vec3 => [x, hill(x, z), z]
/** A tile's ground plan, a little inside its square. */
const square = (tx: number, tz: number) => ({ at: [(tx + 0.5) * TILE, 0, (tz + 0.5) * TILE] as Vec3, size: [TILE - 1, 1, TILE - 1] as Vec3 })

/** Two by two 64 m chunks of hills, 128 m across: 8 by 8 tiles of 16 m and their aprons. */
async function land(): Promise<World> {
    const w = await createWorld()
    for (let cx = 0; cx < 2; cx++) for (let cz = 0; cz < 2; cz++) w.heightfield({ at: [cx * 64, 0, cz * 64], size: [64, 64], heights: hills(cx * 64, cz * 64) })
    return w
}

const made = async (o: Partial<TiledNavOptions> = {}) => {
    const w = await land()
    return { w, nav: await w.nav({ radius: 0.4, tile: TILE, budget: 0, ...o }) }
}
const done = (...ms: { w: World, nav: TiledNav }[]) => { for (const m of ms) { m.nav.dispose(); m.w.dispose() } }
const same = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b))

describe("later", () => {
    it("builds nothing when made, then builds the same tiles as a nav made at once", async () => {
        const now = await made(), later = await made({ later: true })
        expect(now.nav.pending).toBe(0)
        expect(later.nav.tiles).toBe(0)
        // Each tile the land reaches, its aprons included, which build empty.
        expect(later.nav.pending).toBe(100)
        expect(now.nav.tiles).toBe(64)
        expect(later.nav.path(at(8, 8), at(120, 120))).toEqual([])
        later.nav.update(Infinity)
        expect(later.nav.pending).toBe(0)
        expect(same(later.nav.exportTiles(), now.nav.exportTiles())).toBe(true)
        done(now, later)
    })

    it("is built by the world's steps a budget at a time", async () => {
        const later = await made({ later: true, budget: 1 })
        let steps = 0
        while (later.nav.pending > 0 && steps < 1000) { later.w.step(); steps++ }
        expect(later.nav.pending).toBe(0)
        expect(later.nav.tiles).toBe(64)
        expect(steps).toBeGreaterThan(1)
        expect(later.nav.path(at(8, 8), at(120, 120)).length).toBeGreaterThan(0)
        done(later)
    })

    it("leaves kept tiles as they were: taken in when made, checked at the next update", async () => {
        const first = await made()
        const kept = await made({ kept: first.nav.exportTiles(), later: true })
        expect(kept.nav.kept!.tiles).toBe(first.nav.tiles)
        kept.nav.update(Infinity)
        expect(same(kept.nav.exportTiles(), first.nav.exportTiles())).toBe(true)
        done(first, kept)
    })
})

describe("update(ms, near)", () => {
    it("builds the tiles nearest the point first, by their middles, across the ground", async () => {
        const { w, nav } = await made({ later: true })
        const near = at(120, 8)
        nav.update(1e-9, near)
        // One tile a call: the one under the point.
        expect(nav.ready(square(7, 0))).toBe(true)
        expect(nav.ready(square(0, 7))).toBe(false)
        // Then the four beside it, a tile away, before the four at its corners, further.
        for (let i = 0; i < 4; i++) nav.update(1e-9, near)
        for (const [tx, tz] of [[6, 0], [8, 0], [7, -1], [7, 1]]) expect(nav.ready(square(tx, tz))).toBe(true)
        expect(nav.ready(square(6, 1))).toBe(false)
        expect(nav.ready(square(5, 0))).toBe(false)
        done({ w, nav })
    })

    it("left out, builds in the order the tiles went stale, which is not nearest first", async () => {
        const { w, nav } = await made({ later: true })
        nav.update(1e-9)
        expect(nav.ready(square(7, 0))).toBe(false)
        done({ w, nav })
    })

    it("in any order, builds the same floor", async () => {
        const plain = await made({ later: true }), near = await made({ later: true })
        plain.nav.update(Infinity)
        while (near.nav.update(1e-9, at(120, 8)) > 0) { /* a tile a call */ }
        const from = at(8, 8), to = at(120, 120)
        expect(near.nav.path(from, to)).toEqual(plain.nav.path(from, to))
        expect(near.nav.polygons().indices.length).toBe(plain.nav.polygons().indices.length)
        done(plain, near)
    })

    it("refuses a near that is not a point", async () => {
        const { w, nav } = await made({ later: true })
        expect(() => nav.update(1, [1, 2] as any)).toThrow(/near is a point/)
        expect(() => nav.update(1, [1, NaN, 2])).toThrow(/near is a point/)
        expect(nav.tiles).toBe(0)
        done({ w, nav })
    })
})

describe("ready(box)", () => {
    it("is false until the tiles under the box are built, and counts no tile beside it", async () => {
        const { w, nav } = await made({ later: true })
        const box = { at: [40, 0, 40] as Vec3, size: [20, 4, 20] as Vec3 }
        expect(nav.ready(box)).toBe(false)
        // 30 to 50 m across: tiles 1 to 3 each way, nine of them, and none of their aprons.
        for (let i = 0; i < 9; i++) nav.update(1e-9, [40, 0, 40])
        expect(nav.ready(box)).toBe(true)
        expect(nav.pending).toBeGreaterThan(0)
        // 14 to 66 m reaches tiles 0 and 4, not built yet.
        expect(nav.ready({ at: [40, 0, 40], size: [52, 4, 52] })).toBe(false)
        done({ w, nav })
    })

    it("reads the world as it stands: a block, or a body made, makes it false again until rebuilt", async () => {
        const { w, nav } = await made()
        const box = square(2, 2)
        expect(nav.ready(box)).toBe(true)
        const b = nav.block({ at: [40, hill(40, 40), 40], size: [2, 2, 2] })
        expect(nav.ready(box)).toBe(false)
        expect(nav.ready(square(6, 6))).toBe(true)
        nav.update(Infinity)
        expect(nav.ready(box)).toBe(true)
        b.remove()
        expect(nav.ready(box)).toBe(false)
        nav.update(Infinity)
        w.box({ at: [100, hill(100, 100) + 1, 100], size: [2, 2, 2] })
        expect(nav.ready(square(6, 6))).toBe(false)
        expect(nav.ready(box)).toBe(true)
        done({ w, nav })
    })

    it("takes a turned box by its ground plan, is true where there is no floor, and refuses what is not a box", async () => {
        const { w, nav } = await made({ later: true })
        while (nav.update(1e-9, [8, 0, 8]) > 0 && !nav.ready(square(0, 0))) { /* nearest first */ }
        // 14 m square, turned 45 degrees about the middle of tile 0, 0, reaches past it into the tiles round it.
        expect(nav.ready({ ...square(0, 0), size: [14, 1, 14] })).toBe(true)
        expect(nav.ready({ ...square(0, 0), size: [14, 1, 14], yaw: 45 })).toBe(false)
        expect(nav.ready({ at: [1000, 0, 1000], size: [4, 4, 4] })).toBe(true)
        expect(() => nav.ready({ at: [0, 0, 0], size: [0, 1, 1] })).toThrow(/nav.ready: a box has a finite at and a positive size/)
        nav.dispose()
        expect(() => nav.ready(square(0, 0))).toThrow(/disposed/)
        w.dispose()
    })
})
