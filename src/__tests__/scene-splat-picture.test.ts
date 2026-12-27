/**
 * `scene.splatPicture` and the meshes that show one, as the calls they make on
 * OneJS's ModelBridge (tested, drawn, in OneJS's SplatPictureEditModeTests).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { createScene } from "../models"
import type { Scene, SplatPicture } from "../models"
import { HOSTS, missingMember } from "./fake-cs"
import type { Host } from "./fake-cs"

const NEW = ["CreateSplatPicture", "SetSplatPicture", "DestroySplatPicture", "SetMeshSplatPicture"]
const SQUARE = { positions: [-1, -1, 0, -1, 1, 0, 1, 1, 0, 1, -1, 0], indices: [0, 1, 2, 0, 2, 3], uvs: [0, 0, 0, 1, 1, 1, 1, 0] }
const grass = { name: "grass" } as any, dirt = { name: "dirt" } as any, rock = { name: "rock" } as any
const byVertex = new Float32Array(8).fill(0.5)
const dots = (size: number, fill = 255) => new Uint8Array(size * size * 4).fill(fill)

let calls: [string, ...unknown[]][]
let answers: Record<string, unknown>
let savedCS: unknown
let dispose: () => void

/** A bridge that records, answering `answers`; `older` lacks the picture's calls, as that kind of host does. */
function host(older?: Host) {
    let next = 40
    const bridge = new Proxy({}, {
        get(_t, name: string) {
            if (older !== undefined && NEW.includes(name)) return older === "proxy" ? missingMember("OneJS.Models.ModelBridge", name) : undefined
            return (...args: unknown[]) => {
                calls.push([name, ...args])
                if (name in answers) return answers[name]
                if (name === "CreateMesh" || name === "Spawn" || name === "CreateSplatPicture") return ++next
                if (name.startsWith("SetMesh") || name === "SetSplatPicture") return ""
                if (name === "Unload") return true
                return undefined
            }
        },
    })
    ;(globalThis as any).CS = { OneJS: { Models: { ModelBridge: bridge } } }
}

const of = (name: string) => calls.filter((c) => c[0] === name).map((c) => c.slice(1))
function scene(): Scene {
    const made = createScene()
    dispose = made.dispose
    return made.scene
}

beforeEach(() => {
    calls = []
    answers = {}
    savedCS = (globalThis as any).CS
    host()
})

afterEach(() => {
    dispose?.()
    ;(globalThis as any).CS = savedCS
})

describe("scene.splatPicture", () => {
    it("sends its dots once, and what set gives, null for what it leaves out", () => {
        const s = scene()
        const weights = dots(3), colors = dots(3, 9)
        const picture = s.splatPicture({ size: 3, weights, colors })
        expect(picture.size).toBe(3)
        expect(of("CreateSplatPicture")).toEqual([[3]])
        const [id, w, c] = of("SetSplatPicture")[0]!
        expect(id).toBeGreaterThan(0)
        expect(w).toBe(weights)
        expect(c).toBe(colors)
        const later = dots(3, 1)
        picture.set({ colors: later })
        picture.set({ weights: later })
        picture.set({})
        expect(of("SetSplatPicture").slice(1)).toEqual([[id, null, later], [id, later, null]])
        s.splatPicture({ size: 2, weights: dots(2) })
        expect(of("SetSplatPicture")[3]![2], "no colours").toBeNull()
    })

    it("refuses what the bridge cannot take, before asking it", () => {
        const s = scene()
        for (const size of [1, 514, 2.5, Number.NaN, "3" as any]) {
            expect(() => s.splatPicture({ size, weights: dots(3) })).toThrow(`scene.splatPicture: size is ${size}`)
        }
        expect(() => s.splatPicture({ size: 3, weights: undefined as any })).toThrow("weights are required")
        expect(() => s.splatPicture({ size: 3, weights: [1, 2] as any })).toThrow("weights are a Uint8Array")
        expect(() => s.splatPicture({ size: 3, weights: new Uint8Array(27) })).toThrow("weights has 27 bytes, and 3 by 3 dots take 36")
        expect(() => s.splatPicture({ size: 3, weights: dots(3), colors: dots(2) })).toThrow("colors has 16 bytes")
        expect(of("CreateSplatPicture")).toHaveLength(0)
        const picture = s.splatPicture({ size: 3, weights: dots(3) })
        expect(() => picture.set({ weights: dots(2) })).toThrow("picture.set: weights has 16 bytes")
        expect(of("SetSplatPicture")).toHaveLength(1)
    })

    it("leaves nothing behind when the bridge refuses it", () => {
        const s = scene()
        answers.SetSplatPicture = "the graphics card is full"
        expect(() => s.splatPicture({ size: 3, weights: dots(3) })).toThrow("[oj] scene.splatPicture: the graphics card is full")
        expect(of("DestroySplatPicture").at(-1)![0]).toBe(of("SetSplatPicture")[0]![0])
    })

    it("is destroyed once, and says so when used after", () => {
        const s = scene()
        const picture = s.splatPicture({ size: 3, weights: dots(3) })
        const asked = of("DestroySplatPicture").length
        picture.destroy()
        picture.destroy()
        expect(of("DestroySplatPicture").slice(asked)).toEqual([[of("SetSplatPicture")[0]![0]]])
        expect(() => picture.set({ weights: dots(3) })).toThrow("not destroyed")
        expect(() => s.mesh({ ...SQUARE, splat: { layers: [grass, dirt], weights: byVertex, picture } })).toThrow("scene.mesh splat picture is no picture there is")
        expect(of("CreateMesh"), "refused before a model is made").toHaveLength(0)
    })

    it("belongs to its scene", () => {
        const picture = scene().splatPicture({ size: 3, weights: dots(3) })
        dispose()
        const s = scene()
        expect(() => s.mesh({ ...SQUARE, splat: { layers: [grass, dirt], weights: byVertex, picture } })).toThrow("a scene that is gone")
        const asked = of("DestroySplatPicture").length
        picture.destroy()
        expect(of("DestroySplatPicture"), "its id may be another picture's by now").toHaveLength(asked)
    })

    for (const older of HOSTS) {
        it(`says it needs a newer OneJS on one without it (${older})`, () => {
            host(older)
            const s = scene()
            expect(() => s.splatPicture({ size: 3, weights: dots(3) })).toThrow("needs a newer OneJS")
            s.mesh({ ...SQUARE, splat: { layers: [grass, dirt], weights: byVertex } }).splatPicture = null
            expect(of("CreateMesh"), "a splat without one is drawn as ever").toHaveLength(1)
        })
    }
})

describe("a splat painted from a picture", () => {
    const idOf = (nth = 0) => of("SetSplatPicture")[nth]![0]
    let s: Scene, picture: SplatPicture
    beforeEach(() => {
        s = scene()
        picture = s.splatPicture({ size: 3, weights: dots(3) })
    })

    it("makes no new call without one", () => {
        const before = calls.length
        const model = s.mesh({ ...SQUARE, splat: { layers: [grass, dirt], weights: byVertex } })
        expect(model.splatPicture).toBeNull()
        model.splatPicture = null
        expect(calls.slice(before).map((c) => c[0]).filter((n) => NEW.includes(n))).toEqual([])
    })

    it("shows it at once, after the splat and before the vertices, each layer reading its own byte", () => {
        const model = s.mesh({ ...SQUARE, splat: { layers: [grass, dirt, rock], weights: new Float32Array(12), picture } })
        expect(model.splatPicture).toBe(picture)
        expect(of("SetMeshSplatPicture")).toEqual([[model.id, idOf(), 0, 1, 2, -1, 0, 0, 0]])
        const order = calls.map((c) => c[0])
        expect(order.indexOf("SetMeshSplatPicture")).toBeGreaterThan(order.indexOf("SetMeshSplat"))
        expect(order.indexOf("SetMeshSplatPicture")).toBeLessThan(order.lastIndexOf("SetMeshOnce"))
    })

    it("takes the channels and the fade it is given, and keeps them for a picture set later", () => {
        const model = s.mesh({ ...SQUARE, splat: { layers: [grass, dirt, rock], weights: new Float32Array(12), channels: [2, null, 0], pictureFade: [90, 120] } })
        expect(of("SetMeshSplatPicture")).toHaveLength(0)
        model.splatPicture = picture
        expect(of("SetMeshSplatPicture")).toEqual([[model.id, idOf(), 2, -1, 0, -1, 90, 120, 0.3]])
        const other = s.splatPicture({ size: 3, weights: dots(3) })
        model.splatPicture = other
        expect(model.splatPicture).toBe(other)
        model.splatPicture = null
        expect(model.splatPicture).toBeNull()
        expect(of("SetMeshSplatPicture").slice(1).map((c) => c[1])).toEqual([idOf(1), 0])
    })

    it("has none once its picture is destroyed, and takes another", () => {
        const model = s.mesh({ ...SQUARE, splat: { layers: [grass, dirt], weights: byVertex, picture } })
        picture.destroy()
        expect(model.splatPicture).toBeNull()
        const asked = of("SetMeshSplatPicture").length
        model.splatPicture = null
        expect(of("SetMeshSplatPicture"), "OneJS took it off").toHaveLength(asked)
        model.splatPicture = s.splatPicture({ size: 3, weights: dots(3) })
        expect(of("SetMeshSplatPicture")).toHaveLength(asked + 1)
    })

    it("keeps the one it had when OneJS refuses another, and unloads a mesh made with one refused", () => {
        const model = s.mesh({ ...SQUARE, splat: { layers: [grass, dirt], weights: byVertex, picture } })
        const other = s.splatPicture({ size: 3, weights: dots(3) })
        answers.SetMeshSplatPicture = "no"
        expect(() => { model.splatPicture = other }).toThrow("[oj] mesh.splatPicture: no")
        expect(model.splatPicture).toBe(picture)
        expect(() => s.mesh({ ...SQUARE, splat: { layers: [grass, dirt], weights: byVertex, picture } })).toThrow("[oj] scene.mesh splat picture: no")
        expect(of("Unload")).toHaveLength(1)
    })

    it("refuses channels and fades that say nothing, and a mesh with no splat", () => {
        const splat = { layers: [grass, dirt], weights: byVertex }
        const meshes = of("CreateMesh").length
        expect(() => s.mesh({ ...SQUARE, splat: { ...splat, channels: [0] } })).toThrow("channels are one a layer, 2 here")
        for (const bad of [4, -1, 0.5, undefined as any]) expect(() => s.mesh({ ...SQUARE, splat: { ...splat, channels: [0, bad] } })).toThrow(`layer 1's channel is ${bad}`)
        expect(() => s.mesh({ ...SQUARE, splat: { ...splat, channels: [null, null] } })).toThrow("every channel is null")
        for (const bad of [[120, 90], [5, 5], [-1, 5], [0, Infinity], [Number.NaN, 5], 90 as any]) expect(() => s.mesh({ ...SQUARE, splat: { ...splat, pictureFade: bad as any } })).toThrow("pictureFade is")
        expect(() => s.mesh({ ...SQUARE, splat: { ...splat, picture: {} as any } })).toThrow("give one made by scene.splatPicture")
        expect(of("CreateMesh")).toHaveLength(meshes)
        expect(() => { s.mesh(SQUARE).splatPicture = picture }).toThrow("made without one")
    })
})
