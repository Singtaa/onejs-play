// A nav's queries reuse the wasm objects Detour writes its answers into (Tachi 0e3008cd, after PrimoEden Win 004 timed
// them at a third of findNearestPoly and wayOn): made once per nav, freed by its dispose. Each answer is copied out
// before it is returned, so one held from the last query is never the next one's.
import fs from "node:fs"
import path from "node:path"
import { setWasmModule } from "../../wasm"
import { RAPIER_VERSION } from "../../physics3d/rapier.version"
import { RECAST_VERSION } from "../recast.version"
import { createWorld, type World } from "../../physics3d/world"
import { loadRecast, type Nav } from "../nav"
import type { Vec3 } from "../../models"

const WA = (globalThis as any).WebAssembly
const assets = path.resolve(import.meta.dirname, "../../../assets/@ojplay/wasm")

beforeAll(() => {
    setWasmModule("rapier3d", new WA.Module(fs.readFileSync(path.join(assets, `rapier3d-${RAPIER_VERSION}.wasm`))))
    setWasmModule("recast", new WA.Module(fs.readFileSync(path.join(assets, `recast-${RECAST_VERSION}.wasm`))))
})

/** A 40 m floor with a wall across the middle, open at both ends: a way across it turns. */
async function walled(): Promise<World> {
    const w = await createWorld()
    w.box({ at: [0, -0.5, 0], size: [40, 1, 40] })
    w.box({ at: [0, 1, 0], size: [30, 2, 1] })
    return w
}

const KINDS = [{ name: "solo", o: {} }, { name: "tiled", o: { tile: 8 } }] as const

/** The wasm objects alive now, by class, as the WebIDL binder keeps them. */
async function alive(): Promise<Record<string, number>> {
    const M = (await loadRecast()).Raw.Module as any
    const out: Record<string, number> = {}
    for (const c of ["Vec3", "BoolRef", "IntRef", "UnsignedIntRef", "UnsignedIntArray", "FloatArray", "UnsignedCharArray"]) out[c] = Object.keys(M.getCache(M[c])).length
    return out
}

describe.each(KINDS)("a $name nav's queries", ({ o }) => {
    it("free no wasm object a call: what Detour writes into is made once per nav", async () => {
        const w = await walled()
        const nav = await w.nav(o) as Nav
        nav.path([-5, 0, -10], [5, 0, 10])
        const M = (await loadRecast()).Raw.Module as any
        const destroy = M.destroy
        let freed = 0
        M.destroy = (obj: unknown) => { freed++; return destroy(obj) }
        try {
            for (let i = 0; i < 20; i++) {
                expect(nav.path([-5 + i * 0.1, 0, -10], [5, 0, 10]).length).toBeGreaterThan(1)
                expect(nav.nearest([i, 0.5, 2])).not.toBeNull()
            }
        } finally {
            M.destroy = destroy
        }
        expect(freed).toBe(0)
        w.dispose()
    })

    it("give answers that stay as they were after the next query", async () => {
        const w = await walled()
        const nav = await w.nav(o) as Nav
        const first = nav.path([-5, 0, -10], [5, 0, 10]), near = nav.nearest([3, 0.5, -7])!
        const firstSeen = JSON.stringify(first), nearSeen = JSON.stringify(near)
        const second = nav.path([10, 0, 10], [-12, 0, -10]), far = nav.nearest([-9, 0.5, 12])!
        expect(JSON.stringify(first)).toBe(firstSeen)
        expect(JSON.stringify(near)).toBe(nearSeen)
        expect(JSON.stringify(second)).not.toBe(firstSeen)
        expect(JSON.stringify(far)).not.toBe(nearSeen)
        // Every corner its own frozen array, none shared between answers.
        const corners = new Set<Vec3>([...first, ...second, near, far])
        expect(corners.size).toBe(first.length + second.length + 2)
        for (const c of corners) expect(Object.isFrozen(c)).toBe(true)
        w.dispose()
    })

    it("never answer a failed search with the last one found", async () => {
        const w = await walled()
        const nav = await w.nav(o) as Nav
        expect(nav.nearest([3, 0.5, -7])).not.toBeNull()
        expect(nav.nearest([NaN, 0.5, -7])).toBeNull()
        expect(nav.path([-5, 0, -10], [5, 0, 10]).length).toBeGreaterThan(1)
        expect(nav.path([NaN, 0, -10], [5, 0, 10])).toEqual([])
        w.dispose()
    })

    it("hold nothing once the nav is disposed", async () => {
        const before = await alive()
        const w = await walled()
        const nav = await w.nav(o) as Nav
        nav.path([-5, 0, -10], [5, 0, 10])
        nav.nearest([3, 0.5, -7])
        nav.dispose()
        expect(await alive()).toEqual(before)
        expect(() => nav.path([-5, 0, -10], [5, 0, 10])).toThrow(/disposed/)
        expect(() => nav.nearest([3, 0.5, -7])).toThrow(/disposed/)
        w.dispose()
    })
})
