/**
 * scene.mesh on a OneJS with SetMeshOnce, which keeps no copy of a mesh's first
 * vertices (OneJS's MeshMemoryEditModeTests has the bridge's half): the first
 * write goes to it, and a set after it brings what the cart left out, once.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { createScene } from "../models"
import { ChartCache } from "../light/bake"

type Call = [string, ...any[]]

let calls: Call[]
let answer: string
let savedCS: unknown
let dispose: () => void

function recorder(): any {
    let next = 40
    return new Proxy({}, {
        get(_t, name: string) {
            return (...args: unknown[]) => {
                // bridgeHas's own question, which names no model.
                if (name === "SetMeshOnce" && args[0] === -1) return "there is no mesh model -1"
                calls.push([name, ...args])
                if (name === "CreateMesh" || name === "Spawn") return ++next
                if (name === "SetMesh" || name === "SetMeshOnce") return answer
                if (name.startsWith("SetMesh")) return ""
                if (name === "LightMesh") return ""
                if (name === "Unload") return true
                return undefined
            }
        },
    })
}

const of = (name: string) => calls.filter((c) => c[0] === name)
const last = (name: string) => of(name).at(-1)!

beforeEach(() => {
    calls = []
    answer = ""
    savedCS = (globalThis as any).CS
    ;(globalThis as any).CS = { OneJS: { Models: { ModelBridge: recorder() } } }
})

afterEach(() => {
    dispose?.()
    ;(globalThis as any).CS = savedCS
})

function scene() {
    const made = createScene()
    dispose = made.dispose
    return made.scene
}

const f = (n: number, by = 1) => Float32Array.from({ length: n }, (_, i) => i * by)
const square = () => ({
    positions: new Float32Array([-1, -1, 0, -1, 1, 0, 1, 1, 0, 1, -1, 0]), indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    normals: f(12), colors: f(16, 0.01), uvs: f(8), sway: f(4, 0.1),
})

describe("scene.mesh on a OneJS that keeps no copy of a mesh's first vertices", () => {
    it("writes a mesh that is never set again once, with the cart's own arrays, and through nothing else", () => {
        const d = square()
        const model = scene().mesh(d)
        expect(of("SetMeshOnce")).toEqual([["SetMeshOnce", model.id, d.positions, d.indices, d.normals, d.colors, d.uvs, null, d.sway]])
        expect(of("SetMeshOnce")[0]![2]).toBe(d.positions)
        expect(of("SetMesh")).toHaveLength(0)
    })

    it("fills what the first set after leaves out, and leaves it out of the ones after that", () => {
        const d = square()
        const model = scene().mesh(d)
        const moved = f(12, 2)
        model.set({ positions: moved })
        expect(last("SetMesh")).toEqual(["SetMesh", model.id, moved, d.indices, d.normals, d.colors, d.uvs, null, d.sway])
        model.set({ positions: moved })
        expect(last("SetMesh")).toEqual(["SetMesh", model.id, moved, null, null, null, null, null, null])
        expect(of("SetMeshOnce")).toHaveLength(1)
    })

    it("fills with what the mesh was made with, though the cart has written over its arrays since", () => {
        const d = square()
        const model = scene().mesh(d)
        const { normals, colors, indices } = square()
        d.normals.fill(9); d.colors.fill(9); d.indices.fill(0)
        model.set({ positions: d.positions })
        expect(last("SetMesh")[3]).toEqual(indices)
        expect(last("SetMesh")[4]).toEqual(normals)
        expect(last("SetMesh")[5]).toEqual(colors)
    })

    it("sends what a set gives over what was kept, and with another number of vertices fills its indices alone", () => {
        const s = scene()
        const model = s.mesh(square())
        const colors = f(12, 0.02)
        model.set({ positions: f(12), colors })
        expect(last("SetMesh")[5]).toBe(colors)

        const grown = s.mesh(square())
        answer = "normals are required whenever the number of vertices changes"
        expect(() => grown.set({ positions: f(15) })).toThrow("[oj] mesh.set: normals are required whenever the number of vertices changes")
        expect(last("SetMesh").slice(3)).toEqual([square().indices, null, null, null, null, null])
        answer = ""
        grown.set({ positions: f(12) })
        expect(last("SetMesh")[4], "a refused set lets go of nothing").toEqual(square().normals)
    })

    it("brings a splat's weights and a layered sway back as OneJS takes them", () => {
        const s = scene()
        const { positions, indices, uvs } = square()
        const splat = s.mesh({ positions, indices, uvs, splat: { layers: [{} as any, {} as any], weights: f(8, 0.1) } })
        splat.set({ positions })
        expect(last("SetMesh")).toEqual(["SetMesh", splat.id, positions, indices, null, null, uvs, f(8, 0.1)])
        const tree = s.mesh({ positions, indices, sway: { trunk: [1, 2, 3, 4] } })
        const layered = last("SetMeshOnce")[8]
        expect(layered).toHaveLength(16)
        tree.set({ positions })
        expect(last("SetMesh")[8]).toEqual(layered)
    })

    it("says what the bridge found wrong with the first vertices, and frees the model", () => {
        const s = scene()
        answer = "index 2 is 9, and there are 4 vertices (0 to 3)"
        expect(() => s.mesh(square())).toThrow("[oj] scene.mesh: index 2 is 9")
        expect(of("Unload")).toHaveLength(1)
    })
})

describe("ChartCache", () => {
    it("has the model's triangles held before it reads them, once a model", async () => {
        const order: string[] = []
        const charts = new ChartCache((m) => { order.push(`readable ${m.id}`) })
        const bridge = { LightMesh: (id: number) => { order.push(`read ${id}`); return "" } }
        await charts.get(bridge, { id: 7 } as any)
        await charts.get(bridge, { id: 7 } as any)
        expect(order).toEqual(["readable 7", "read 7"])
    })
})
