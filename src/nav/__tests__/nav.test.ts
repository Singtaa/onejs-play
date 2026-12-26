import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { setWasmModule } from "../../wasm"
import { RAPIER_VERSION } from "../../physics3d/rapier.version"
import { RECAST_VERSION, RECAST_WASM_SHA256, RECAST_WASM_IMPORTS } from "../recast.version"
import { createWorld } from "../../physics3d/world"
import { loadRecast } from "../nav"
import type { Vec3 } from "../../models"

const WA = (globalThis as any).WebAssembly
const assets = path.resolve(import.meta.dirname, "../../../assets/@ojplay/wasm")
const recastWasm = fs.readFileSync(path.join(assets, `recast-${RECAST_VERSION}.wasm`))

beforeAll(() => {
    setWasmModule("rapier3d", new WA.Module(fs.readFileSync(path.join(assets, `rapier3d-${RAPIER_VERSION}.wasm`))))
    setWasmModule("recast", new WA.Module(recastWasm))
})

describe("the vendored Recast", () => {
    it("is the installed release, byte for byte, with the imports it records", () => {
        const pkgDir = path.resolve(import.meta.dirname, "../../../node_modules/@recast-navigation")
        for (const name of ["core", "generators", "wasm"]) {
            expect(JSON.parse(fs.readFileSync(path.join(pkgDir, name, "package.json"), "utf8")).version, name).toBe(RECAST_VERSION)
        }
        expect(createHash("sha256").update(recastWasm).digest("hex")).toBe(RECAST_WASM_SHA256)
        expect(createHash("sha256").update(fs.readFileSync(path.join(pkgDir, "wasm/dist/recast-navigation.wasm.wasm"))).digest("hex")).toBe(RECAST_WASM_SHA256)
        const imports = WA.Module.imports(new WA.Module(recastWasm)) as { module: string, name: string }[]
        expect(imports.map((i) => `${i.module}.${i.name}`)).toEqual(RECAST_WASM_IMPORTS)
        expect(fs.readFileSync(path.resolve(import.meta.dirname, "../recast.vendor.js"), "utf8")).not.toMatch(/base64,AGFzbQ/)
    })
})

const len = (from: Vec3, pts: Vec3[]) => {
    let d = 0, a = from
    for (const p of pts) { d += Math.hypot(p[0] - a[0], p[2] - a[2]); a = p }
    return d
}

describe("world.nav", () => {
    /** A 20 x 20 floor with a wall across the middle and a gap at x = 7. */
    async function walled() {
        const w = await createWorld()
        w.box({ at: [0, -0.5, 0], size: [20, 1, 20], layer: "floor" })
        w.box({ at: [-1.5, 1, 0], size: [17, 2, 1], layer: "wall" })
        w.box({ at: [9.5, 1, 0], size: [1, 2, 1], layer: "wall" })
        return w
    }

    it("goes round a wall through its gap, and ends where it was asked", async () => {
        const w = await walled()
        const nav = await w.nav({ radius: 0.3 })
        const from: Vec3 = [0, 0, -5], to: Vec3 = [0, 0, 5]
        const path = nav.path(from, to)
        expect(path.length).toBeGreaterThan(1)
        const end = path.at(-1)!
        expect(Math.hypot(end[0] - to[0], end[2] - to[2])).toBeLessThan(0.2)
        // Through the gap, which is between x = 7 and x = 9: no corner crosses the wall elsewhere.
        expect(path.some((p) => p[0] > 6.5 && p[0] < 9.5)).toBe(true)
        // Two legs to the gap at about x = 8: 2 * hypot(8, 5) = 18.9 m, against 10 m straight through the wall.
        expect(len(from, path)).toBeGreaterThan(18)
        expect(len(from, path)).toBeLessThan(20)
        // And every leg clears the wall by the radius, checked by the physics world itself.
        let a = from
        for (const p of path) {
            expect(w.canSee([a[0], 0.5, a[2]], [p[0], 0.5, p[2]], { only: ["wall"] }), `${a} to ${p}`).toBe(true)
            a = p
        }
        nav.dispose()
        w.dispose()
    })

    it("walks straight when nothing is in the way", async () => {
        const w = await walled()
        const nav = await w.nav()
        const path = nav.path([-5, 0, -5], [5, 0, -6])
        expect(path.length).toBe(1)
        w.dispose()
    })

    it("has no way from somewhere off the floor, and refuses after dispose", async () => {
        const w = await walled()
        const nav = await w.nav()
        expect(nav.path([50, 0, 50], [0, 0, 5])).toEqual([])
        nav.dispose()
        expect(() => nav.path([0, 0, -5], [0, 0, 5])).toThrow(/disposed/)
        w.dispose()
    })

    it("only counts static, solid bodies, from the layers asked for", async () => {
        const w = await walled()
        w.box({ at: [8, 1, 0], size: [2, 2, 1], dynamic: true })
        w.box({ at: [8, 1, -3], size: [4, 2, 1], trigger: true })
        const nav = await w.nav()
        expect(nav.path([0, 0, -5], [0, 0, 5]).some((p) => p[0] > 6.5 && p[0] < 9.5)).toBe(true)
        const floorOnly = await w.nav({ only: ["floor"] })
        expect(floorOnly.path([0, 0, -5], [0, 0, 5]).length).toBe(1)
        await expect(w.nav({ only: ["nothing"] })).rejects.toThrow(/no static bodies to walk on in layers nothing/)
        w.dispose()
    })

    it("climbs onto a low platform and not a high one", async () => {
        const w = await createWorld()
        w.box({ at: [0, -0.5, 0], size: [20, 1, 20] })
        w.box({ at: [5, 0.1, 0], size: [4, 0.2, 4] })
        w.box({ at: [-5, 1, 0], size: [4, 2, 4] })
        const nav = await w.nav({ stepHeight: 0.3 })
        expect(nav.path([0, 0, 0], [5, 0.2, 0]).at(-1)![1]).toBeCloseTo(0.2, 1)
        const high = nav.path([0, 0, 0], [-5, 2, 0]).at(-1)!
        expect(high[1]).toBeLessThan(0.5)
        w.dispose()
    })

    // PrimoEden walked its bots into boulders: the floor under a body taller than the walker read as a room.
    for (const tiled of [false, true]) {
        it(`has no floor inside a box, a turned box or a boulder${tiled ? ", tiled" : ""}, and keeps a low platform's top`, async () => {
            const w = await createWorld()
            w.box({ at: [0, -0.5, 0], size: [60, 1, 60] })
            w.box({ at: [0, 4, 0], size: [20, 8, 20] })
            w.box({ at: [15, 0.1, 0], size: [4, 0.2, 4] })
            w.box({ at: [-20, 1, 0], size: [4, 2, 4], rotation: { yaw: 30 } })
            w.sphere({ at: [0, 2, -20], radius: 2 })
            const nav = await w.nav({ radius: 0.4, ...(tiled ? { tile: 8 } : {}) })
            const inside = nav.nearest([3, 0, 2], 12)!
            expect(Math.abs(inside[0]) > 10.3 || Math.abs(inside[2]) > 10.3, `${inside}`).toBe(true)
            expect(nav.nearest([3, 0, 2], 1)).toBeNull()
            expect(nav.nearest([-20, 0, 0], 0.5)).toBeNull()
            expect(nav.nearest([0, 0, -20], 0.5)).toBeNull()
            const top = nav.nearest([15, 0.3, 0], 0.2)!
            expect(top[1]).toBeGreaterThan(0.15)
            expect(top[1]).toBeLessThan(0.35)
            expect(nav.path([0, 0, -26], [3, 0, 2])).toEqual([])
            expect(nav.path([0, 0, -26], inside).length).toBeGreaterThan(0)
            w.dispose()
        })

        it(`goes round a pillar as a round thing, with no floor inside it${tiled ? ", tiled" : ""}, and over a log on its side`, async () => {
            const w = await createWorld()
            w.box({ at: [0, -0.5, 0], size: [40, 1, 40] })
            w.cylinder({ at: [0, 3, 0], radius: 5, height: 6, rotation: { yaw: 7 } })
            w.cylinder({ at: [12, 0, 0], radius: 0.25, height: 60, rotation: { pitch: 90 } })
            const nav = await w.nav({ radius: 0.4, stepHeight: 0.3, ...(tiled ? { tile: 8 } : {}) })
            expect(nav.nearest([0, 0, 0], 2)).toBeNull()
            // Where a box round it would have a corner there is floor, and against its side there is none.
            expect(nav.nearest([4.3, 0, 4.3], 0.3)).not.toBeNull()
            expect(nav.nearest([0, 0, 4.9], 0.2)).toBeNull()
            const way = nav.path([-8, 0, 0], [8, 0, 0])
            let length = 0, at: readonly number[] = [-8, 0, 0]
            for (const p of way) { length += Math.hypot(p[0] - at[0]!, p[2] - at[2]!); at = p }
            expect(way.every((p) => Math.hypot(p[0], p[2]) > 5.2)).toBe(true)
            expect(length).toBeLessThan(20.5)
            expect(nav.path([8, 0, 0], [16, 0, 0]).at(-1)![0]).toBeCloseTo(16, 0)
            w.dispose()
        })
    }
})

describe("a path not found", () => {
    // Detour's arrays live in the wasm heap, and each is held in the bindings' cache by its pointer until it is freed.
    // A computePath that returned early kept one on every call: millions over a long-running world (primoeden-three Mac 004).
    it("leaves no array behind, on a solo nav or a tiled one, and the count sees one that is", async () => {
        const R = await loadRecast()
        const M = R.Raw.Module as any
        const held = () => ["UnsignedIntArray", "FloatArray", "UnsignedCharArray"].reduce((n, k) => n + Object.keys(M[k].__cache__).length, 0)
        const w = await createWorld()
        w.box({ at: [-10, -0.5, 0], size: [10, 1, 10] })
        w.box({ at: [10, -0.5, 0], size: [10, 1, 10] })
        const N = 2000
        for (const nav of [await w.nav(), await w.nav({ tile: 8 })]) {
            const before = held()
            let found = 0
            for (let i = 0; i < N; i++) {
                // One floor; two floors with no way between, a partial path; an end far off the floor; both ends off it.
                if (nav.path([-12, 0, 0], [-8, 0, 2]).length) found++
                if (nav.path([-10, 0, 0], [10, 0, 0]).length) found++
                expect(nav.path([-10, 0, 0], [90, 0, 90])).toEqual([])
                expect(nav.path([90, 0, -90], [90, 0, 90])).toEqual([])
            }
            expect(found).toBe(2 * N)
            expect(held() - before).toBe(0)
            nav.dispose()
        }
        // The count is not blind: an array nobody frees is one more, and gone again once freed.
        const before = held()
        const kept = new R.UnsignedIntArray()
        expect(held() - before).toBe(1)
        kept.destroy()
        expect(held() - before).toBe(0)
        w.dispose()
    })
})
