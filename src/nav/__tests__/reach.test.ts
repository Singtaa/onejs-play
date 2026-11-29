// nav.reach(from) (Gitea primoeden #4): the floor a walker standing at `from` can get to, asked whether a point is
// on it and for the nearest point of it to any place.
import fs from "node:fs"
import path from "node:path"
import { setWasmModule } from "../../wasm"
import { RAPIER_VERSION } from "../../physics3d/rapier.version"
import { RECAST_VERSION } from "../recast.version"
import { createWorld, type World } from "../../physics3d/world"

const WA = (globalThis as any).WebAssembly
const assets = path.resolve(import.meta.dirname, "../../../assets/@ojplay/wasm")

beforeAll(() => {
    setWasmModule("rapier3d", new WA.Module(fs.readFileSync(path.join(assets, `rapier3d-${RAPIER_VERSION}.wasm`))))
    setWasmModule("recast", new WA.Module(fs.readFileSync(path.join(assets, `recast-${RECAST_VERSION}.wasm`))))
})

const AGENT = { radius: 0.3, tile: 8 }

/** Two floors 20 m deep with a 4 m gap between them along x = 0: west from x = -20 to -2, east from 2 to 20. */
async function islands(): Promise<World> {
    const w = await createWorld()
    w.box({ at: [-11, -0.5, 0], size: [18, 1, 20] })
    w.box({ at: [11, -0.5, 0], size: [18, 1, 20] })
    return w
}

describe("nav.reach", () => {
    it("is the floor a walk gets to, and not the floor across a gap", async () => {
        const w = await islands()
        const nav = await w.nav(AGENT)
        const west = nav.reach([-10, 0, 0])!, east = nav.reach([10, 0, 0])!
        expect(west.polygons).toBeGreaterThan(0)
        expect(east.polygons).toBeGreaterThan(0)
        expect(west.on([-15, 0, 8])).toBe(true)
        expect(west.on([10, 0, 0])).toBe(false)
        expect(east.on([10, 0, 0])).toBe(true)
        expect(east.on([-15, 0, 8])).toBe(false)
        w.dispose()
    })

    it("is null from where there is no floor", async () => {
        const w = await islands()
        const nav = await w.nav(AGENT)
        expect(nav.reach([0, 0, 0])).toBeNull()
        expect(nav.reach([60, 0, 60])).toBeNull()
        w.dispose()
    })

    it("counts height: a point a storey above the floor is not on it", async () => {
        const w = await islands()
        const nav = await w.nav(AGENT)
        const west = nav.reach([-10, 0, 0])!
        expect(west.on([-10, 0.5, 0])).toBe(true)
        expect(west.on([-10, 5, 0])).toBe(false)
        w.dispose()
    })

    it("measures beside the floor round the point, not by the box Detour searches", async () => {
        const w = await islands()
        const nav = await w.nav(AGENT)
        const west = nav.reach([-10, 0, 0])!
        // The west floor's walkable corner is at about (-2.3, 9.7), and four radii are 1.2 m. A metre off it in x and
        // in z is inside Detour's 1.2 m box, and 1.41 m away.
        expect(west.on([-1.6, 0, 9.7])).toBe(true)
        expect(west.on([-1.3, 0, 10.7])).toBe(false)
        expect(nav.reach([-1.6, 0, 9.7])).not.toBeNull()
        expect(nav.reach([-1.3, 0, 10.7])).toBeNull()
        w.dispose()
    })

    it("gives the nearest point of its own floor, never the other's", async () => {
        const w = await islands()
        const nav = await w.nav(AGENT)
        const west = nav.reach([-10, 0, 0])!
        // From the east floor the west floor's nearest point is its east edge, the walker's radius in from x = -2.
        const q = west.nearest([10, 0, 0])!
        expect(q).not.toBeNull()
        expect(q[0]).toBeGreaterThan(-2.7)
        expect(q[0]).toBeLessThan(-2)
        expect(Math.abs(q[2])).toBeLessThan(0.5)
        expect(west.nearest([10, 0, 0], 5)).toBeNull()
        expect(west.nearest([10, 0, 0], 13)).not.toBeNull()
        // A point on it is its own nearest.
        const on = west.nearest([-10, 0, 3])!
        expect(Math.hypot(on[0] + 10, on[2] - 3)).toBeLessThan(0.05)
        expect(() => west.nearest([0, 0, 0], -1)).toThrow(/within is metres/)
        w.dispose()
    })

    it("follows the nav: a wall built across the floor parts it, and taken away joins it again", async () => {
        const w = await createWorld()
        w.box({ at: [0, -0.5, 0], size: [40, 1, 40] })
        const nav = await w.nav(AGENT)
        const r = nav.reach([0, 0, -10])!
        expect(r.on([0, 0, 10])).toBe(true)
        const whole = r.polygons
        const wall = nav.block({ at: [0, 1, 0], size: [50, 2, 2] })
        nav.update(Infinity)
        expect(r.on([0, 0, 10])).toBe(false)
        expect(r.on([0, 0, -10])).toBe(true)
        expect(r.polygons).toBeLessThan(whole)
        expect(r.nearest([0, 0, 10])![2]).toBeLessThan(0)
        wall.remove()
        nav.update(Infinity)
        expect(r.on([0, 0, 10])).toBe(true)
        w.dispose()
    })

    it("finds all of a large floor: more polygons than Detour's default 256 a flood returns", async () => {
        // A pillar every 3 m on a field 120 m square: thousands of polygons, and the far corner is reached.
        const w = await createWorld()
        const size = 120
        w.box({ at: [0, -0.5, 0], size: [size, 1, size] })
        for (let x = -size / 2 + 1.5; x < size / 2; x += 3) for (let z = -size / 2 + 1.5; z < size / 2; z += 3) {
            w.box({ at: [x, 1, z], size: [0.6, 2, 0.6] })
        }
        const nav = await w.nav({ radius: 0.3, cell: 0.3, tile: 16 })
        const r = nav.reach([-size / 2 + 3, 0, -size / 2 + 3])!
        expect(r.polygons).toBeGreaterThan(2048)
        expect(r.on([size / 2 - 3, 0, size / 2 - 3])).toBe(true)
        w.dispose()
    })

    it("refuses on a disposed nav", async () => {
        const w = await islands()
        const nav = await w.nav(AGENT)
        const west = nav.reach([-10, 0, 0])!
        nav.dispose()
        expect(() => nav.reach([-10, 0, 0])).toThrow(/disposed/)
        expect(() => west.on([-10, 0, 0])).toThrow(/disposed/)
        w.dispose()
    })
})
