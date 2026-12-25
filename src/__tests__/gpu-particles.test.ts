/**
 * `scene.gpuParticles`, as the calls it makes on OneJS's ModelBridge (CreateSimPass,
 * SimPassReady, StepSimPass, SetSimPassInstances, ClearSimPass, ReadSimPass,
 * DestroySimPass). What the pass does on the graphics card is checked in a
 * browser on a real GPU (OneJS's Tools/sim-pass-check); this is oj's half:
 * what it refuses before the bridge sees it, the order its calls reach the
 * bridge in, the exact bits of every uniform, and what a game is told when the
 * pass cannot run.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { createScene } from "../models"
import { missingMember } from "./fake-cs"

type Call = [string, ...unknown[]]

let calls: Call[]
let savedCS: unknown
let readyAnswer: string
let readAnswer: string

const WGSL = "@compute @workgroup_size(64) fn simulate() {}"
const OPTIONS = { wgsl: WGSL, slots: 128, stride: 48, uniformBytes: 80 }

// Every ModelBridge method, recorded; `without` names ones an older OneJS lacks.
function bridge(without: string[] = []): any {
    let next = 0
    return new Proxy({}, {
        get(_t, name: string) {
            if (without.includes(name)) return missingMember("OneJS.Models.ModelBridge", name)
            return (...args: unknown[]) => {
                calls.push([name, ...args])
                if (name === "CreateSimPass") return ++next
                if (name === "SimPassReady") return Promise.resolve(readyAnswer)
                if (name === "ReadSimPass") return Promise.resolve(readAnswer)
                return undefined
            }
        },
    })
}

const of = (name: string) => calls.filter((c) => c[0] === name)

const disposals: (() => void)[] = []
function scene() {
    const made = createScene()
    disposals.push(made.dispose)
    return made
}

beforeEach(() => {
    calls = []
    readyAnswer = ""
    readAnswer = ""
    savedCS = (globalThis as any).CS
    ;(globalThis as any).CS = { OneJS: { Models: { ModelBridge: bridge() } } }
})

afterEach(() => {
    for (const d of disposals.splice(0)) d()
    ;(globalThis as any).CS = savedCS
    vi.restoreAllMocks()
})

describe("scene.gpuParticles", () => {
    it("makes one pass on the bridge with its source and sizes, and is ready when the bridge says so", async () => {
        const { scene: s } = scene()
        const pass = s.gpuParticles(OPTIONS)
        expect(of("CreateSimPass")).toEqual([["CreateSimPass", WGSL, 128, 48, 80]])
        await expect(pass.ready).resolves.toBeUndefined()
        expect(pass.error).toBe("")
        expect(pass.slots).toBe(128)
        expect(pass.instances).toBe(128)
    })

    it("refuses sizes the bridge could not make, before asking it", () => {
        const { scene: s } = scene()
        expect(() => s.gpuParticles({ ...OPTIONS, wgsl: "" })).toThrow(/wgsl/)
        expect(() => s.gpuParticles({ ...OPTIONS, stride: 50 })).toThrow(/stride/)
        expect(() => s.gpuParticles({ ...OPTIONS, stride: 0 })).toThrow(/stride/)
        expect(() => s.gpuParticles({ ...OPTIONS, slots: 0 })).toThrow(/slots/)
        expect(() => s.gpuParticles({ ...OPTIONS, slots: 1.5 })).toThrow(/slots/)
        expect(() => s.gpuParticles({ ...OPTIONS, uniformBytes: 70 })).toThrow(/uniformBytes/)
        expect(() => s.gpuParticles({ ...OPTIONS, uniformBytes: 0 })).toThrow(/uniformBytes/)
        // 1,048,576 slots of 48 bytes is 48 MiB, over the 32 MiB a pass may hold.
        expect(() => s.gpuParticles({ ...OPTIONS, slots: 1 << 20 })).toThrow(/32 MiB/)
        expect(of("CreateSimPass")).toEqual([])
    })

    it("sends each step's uniforms as their exact bits, in the order the steps were taken", () => {
        const { scene: s } = scene()
        const pass = s.gpuParticles(OPTIONS)
        const a = new Float32Array(20)
        a[0] = 1.5
        a[1] = -0
        const b = new Uint32Array(20)
        b[0] = 0xffffffff
        b[1] = 7
        pass.step(a, 640)
        pass.step(b, 2)
        const steps = of("StepSimPass")
        expect(steps.map((c) => c[3])).toEqual([640, 2])
        const words = (c: Call) => (c[2] as string).split(",").map(Number)
        expect(words(steps[0]!).slice(0, 2)).toEqual([new Int32Array(new Float32Array([1.5]).buffer)[0], -2147483648])
        expect(words(steps[1]!).slice(0, 2)).toEqual([-1, 7])
        expect(words(steps[0]!)).toHaveLength(20)
    })

    it("takes 0 groups as a step that only updates its uniforms, for a held frame", () => {
        const { scene: s } = scene()
        const pass = s.gpuParticles(OPTIONS)
        pass.step(new Float32Array(20), 0)
        expect(of("StepSimPass").map((c) => c[3])).toEqual([0])
    })

    it("refuses uniforms of the wrong size and a group count WebGPU would refuse", () => {
        const { scene: s } = scene()
        const pass = s.gpuParticles(OPTIONS)
        expect(() => pass.step(new Float32Array(19), 1)).toThrow(/80 bytes/)
        expect(() => pass.step(new Float32Array(20), -1)).toThrow(/groups/)
        expect(() => pass.step(new Float32Array(20), 65536)).toThrow(/groups/)
        expect(() => pass.step(new Float32Array(20), 1.5)).toThrow(/groups/)
        expect(of("StepSimPass")).toEqual([])
    })

    it("draws as many instances as it is told, from 0 to its slots", () => {
        const { scene: s } = scene()
        const pass = s.gpuParticles(OPTIONS)
        pass.instances = 8192 >> 6
        expect(pass.instances).toBe(128)
        pass.instances = 0
        expect(of("SetSimPassInstances").map((c) => c[2])).toEqual([128, 0])
        expect(() => { pass.instances = 129 }).toThrow(/instances/)
        expect(() => { pass.instances = -1 }).toThrow(/instances/)
    })

    it("clears a range of slots as bytes, and the whole pool with no range", () => {
        const { scene: s } = scene()
        const pass = s.gpuParticles(OPTIONS)
        pass.clear(64, 32)
        pass.clear()
        expect(of("ClearSimPass").map((c) => c.slice(2))).toEqual([[64 * 48, 32 * 48], [0, 128 * 48]])
        expect(() => pass.clear(100, 29)).toThrow(/slots/)
    })

    it("reads a range of slots back as the bytes the bridge spells", async () => {
        const { scene: s } = scene()
        const pass = s.gpuParticles(OPTIONS)
        const f = new Float32Array([2.25, -1, 0, 3])
        readAnswer = Array.from(new Int32Array(f.buffer)).join(",")
        const bytes = await pass.read(1, 1)
        expect(of("ReadSimPass").map((c) => c.slice(2))).toEqual([[48, 48]])
        expect(Array.from(new Float32Array(bytes))).toEqual([2.25, -1, 0, 3])
    })

    it("rejects a read the bridge could not make, saying why", async () => {
        const { scene: s } = scene()
        const pass = s.gpuParticles(OPTIONS)
        readAnswer = "!the device was lost"
        await expect(pass.read(0, 1)).rejects.toThrow(/the device was lost/)
    })

    it("tells a game it cannot run, so it can draw its fallback, and then steps nothing", async () => {
        readyAnswer = "unavailable: this page draws with WebGL 2, and a sim pass needs WebGPU"
        const { scene: s } = scene()
        const pass = s.gpuParticles(OPTIONS)
        await expect(pass.ready).rejects.toThrow(/WebGPU/)
        expect(pass.error).toMatch(/WebGPU/)
        pass.step(new Float32Array(20), 1)
        pass.clear()
        expect(of("StepSimPass")).toEqual([])
        expect(of("ClearSimPass")).toEqual([])
        await expect(pass.read(0, 1)).rejects.toThrow(/WebGPU/)
    })

    it("says a compile error as the device wrote it", async () => {
        readyAnswer = "WGSL: 3:7 unresolved type 'vec5f'"
        const { scene: s } = scene()
        const pass = s.gpuParticles(OPTIONS)
        await expect(pass.ready).rejects.toThrow(/vec5f/)
        expect(pass.error).toBe("WGSL: 3:7 unresolved type 'vec5f'")
    })

    it("on a OneJS without sim passes, is a pass that cannot run, not a throw", async () => {
        ;(globalThis as any).CS = { OneJS: { Models: { ModelBridge: bridge(["CreateSimPass"]) } } }
        const { scene: s } = scene()
        const pass = s.gpuParticles(OPTIONS)
        await expect(pass.ready).rejects.toThrow(/newer OneJS/)
        expect(pass.error).toMatch(/newer OneJS/)
        pass.step(new Float32Array(20), 1)
        expect(of("StepSimPass")).toEqual([])
    })

    it("is destroyed once by dispose, and refuses use after it", () => {
        const { scene: s } = scene()
        const pass = s.gpuParticles(OPTIONS)
        pass.dispose()
        pass.dispose()
        expect(of("DestroySimPass")).toEqual([["DestroySimPass", 1]])
        expect(() => pass.step(new Float32Array(20), 1)).toThrow(/disposed/)
        expect(() => { pass.instances = 1 }).toThrow(/disposed/)
    })

    it("goes with its scene: the bridge frees it, and a dispose after asks for nothing", () => {
        const made = createScene()
        const pass = made.scene.gpuParticles(OPTIONS)
        made.dispose()
        expect(of("DisposeAll")).toHaveLength(1)
        pass.dispose()
        expect(of("DestroySimPass")).toEqual([])
        expect(() => pass.step(new Float32Array(20), 1)).toThrow(/disposed/)
    })
})
