import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { startStandalone } from "../standalone"
import { getCurrentRuntime } from "../runtime"
import { assetUrl, setAssetBase } from "../asset"
// @ts-expect-error plain JS
import { prologue } from "../../cli/unity-build.mjs"

/**
 * A stand-in for the OneJS host: a root element, a Screen, a panel whose scale
 * we can read back, and a frame pump we drive by hand.
 */
function fakeHost({ width = 1280, height = 800, dpr = 1 } = {}) {
    const frames: Array<(t: number) => void> = []
    const panelSettings = { scale: 1 }
    const g = globalThis as any
    g.__root = {
        panel: { panelSettings },
        resolvedStyle: { width, height },
    }
    g.CS = { UnityEngine: { Screen: { width: width * dpr, height: height * dpr } } }
    g.devicePixelRatio = dpr
    g.requestAnimationFrame = (fn: (t: number) => void) => { frames.push(fn); return frames.length }
    const teardowns: Array<() => void> = []
    g.__onTeardown = (fn: () => void) => teardowns.push(fn)
    return {
        panelSettings,
        teardowns,
        /** Runs exactly one queued frame. */
        step(t: number) {
            const next = frames.shift()
            next?.(t)
        },
        resize(w: number, h: number, ratio = dpr) {
            g.CS.UnityEngine.Screen = { width: w * ratio, height: h * ratio }
            g.__root.resolvedStyle = { width: w, height: h }
            g.devicePixelRatio = ratio
        },
    }
}

let host: ReturnType<typeof fakeHost>

beforeEach(() => { host = fakeHost() })
afterEach(() => {
    getCurrentRuntime()  // keep the import honest
    const g = globalThis as any
    for (const fn of host.teardowns) fn()
    delete g.__root; delete g.CS; delete g.devicePixelRatio
    delete g.requestAnimationFrame; delete g.__onTeardown; delete g.__csHelpers
})

/**
 * A UnityEngine.Object as OneJS's bridge hands it over: a proxy with a handle.
 * The bridge tests C# null by reference, so an unassigned field (Unity's fake
 * null) arrives as one of these too, and reading a property of it throws in
 * C#, which the bridge logs as "[QuickJS Invoke Error]" before JS can catch
 * it. `bridgeLog` is that log. Unity's bool operator, reached through
 * __csHelpers.callStatic, says whether the object is really there.
 */
const bridgeLog: string[] = []
function unityObject(fields: Record<string, number> | null) {
    const target: Record<string, unknown> = { __csHandle: 7, __csType: "UnityEngine.RenderTexture" }
    for (const name of ["width", "height"]) {
        Object.defineProperty(target, name, {
            get() {
                if (fields === null) {
                    bridgeLog.push(`[QuickJS Invoke Error] GetProp on UnityEngine.RenderTexture.${name} failed: UnassignedReferenceException`)
                    throw new Error("UnassignedReferenceException")
                }
                return fields[name]
            },
        })
    }
    ;(globalThis as any).__csHelpers = {
        callStatic: (type: string, method: string, obj: unknown) => {
            if (type !== "UnityEngine.Object" || method !== "op_Implicit") throw new Error(`unexpected ${type}.${method}`)
            return obj !== target || fields !== null
        },
    }
    return target
}

describe("startStandalone", () => {
    it("installs a runtime, so a game written for the container runs unchanged", () => {
        expect(getCurrentRuntime()).toBeNull()
        const runtime = startStandalone()
        expect(getCurrentRuntime()).toBe(runtime.oj)
        expect(runtime.oj.stage).toEqual({ width: 1280, height: 800, pixelRatio: 1 })
    })

    /** What `build --unity` puts before a cart's entry, run on this oj, as the bundle runs it. */
    function runPrologue(root: string, production: boolean) {
        const body = prologue(root, { production }).split("\n").filter((l: string) => !l.startsWith("import ")).join("\n")
        new Function("setAssetBase", "unityAssets", "react", body)(setAssetBase, {}, {})
    }

    it("keeps the folder the build set for a cart's files, in a player and in the editor, a used cart's too", () => {
        ;(globalThis as any).CS.UnityEngine.Application = { streamingAssetsPath: "/Game/StreamingAssets" }
        runPrologue("/Project/Lightning", true)
        startStandalone()
        expect(assetUrl("clap.wav")).toBe("/Game/StreamingAssets/onejs/carts/Lightning/clap.wav")
        expect(assetUrl("@ada/pad@1.0.0/hum.wav")).toBe("/Game/StreamingAssets/onejs/carts/Lightning/@ada/pad@1.0.0/hum.wav")
        for (const fn of host.teardowns.splice(0)) fn()

        runPrologue("/Project/Lightning", false)
        startStandalone()
        expect(assetUrl("clap.wav")).toBe("/Project/Lightning/clap.wav")
        expect(assetUrl("@ada/pad@1.0.0/hum.wav")).toBe("/Project/Lightning/.oj/carts/@ada/pad@1.0.0/hum.wav")
    })

    it("scales the panel by the pixel ratio, so one logical pixel is one CSS pixel", () => {
        startStandalone()
        expect(host.panelSettings.scale).toBe(1)
    })

    it("accounts for device pixel ratio, so a retina window is not half size", () => {
        host = fakeHost({ width: 1280, height: 800, dpr: 2 })
        const runtime = startStandalone()
        expect(host.panelSettings.scale).toBe(2)
        expect(runtime.oj.stage).toEqual({ width: 1280, height: 800, pixelRatio: 2 })
    })

    it("advances the frame clock", () => {
        const runtime = startStandalone()
        expect(runtime.oj.time.frame).toBe(0)
        host.step(0)
        host.step(16)
        expect(runtime.oj.time.frame).toBe(2)
        expect(runtime.oj.time.dt).toBeCloseTo(0.016, 3)
    })

    it("clamps dt at 100 ms after a stall and keeps the real seconds in realDt", () => {
        const runtime = startStandalone()
        host.step(0)
        host.step(16)
        host.step(366)
        expect(runtime.oj.time.dt).toBeCloseTo(0.1, 6)
        expect(runtime.oj.time.realDt).toBeCloseTo(0.35, 6)
    })

    it("follows the window when it changes, without being told", () => {
        const runtime = startStandalone()
        host.step(0)
        host.resize(2000, 1400)
        host.step(16)
        expect(runtime.oj.stage).toEqual({ width: 2000, height: 1400, pixelRatio: 1 })
    })

    it("rescales the panel when the window moves to a display of a different density", () => {
        const runtime = startStandalone()
        host.step(0)
        host.resize(1280, 800, 2)
        host.step(16)
        expect(host.panelSettings.scale).toBe(2)
        expect(runtime.oj.stage).toEqual({ width: 1280, height: 800, pixelRatio: 2 })
    })

    it("never hands the panel a scale it treats as blank", () => {
        // ResolveScale returns 0 for a non-positive scale, which blanks the panel.
        host = fakeHost({ width: 0, height: 0, dpr: 0 })
        startStandalone()
        expect(host.panelSettings.scale).toBeGreaterThan(0)
    })

    it("sizes the stage from the panel's RenderTexture, not the screen, when the panel renders into one", () => {
        // An in-world screen, or any panel pointed at a targetTexture: the
        // window is 640x480 but the panel lays out across 1920x1080.
        host = fakeHost({ width: 640, height: 480 })
        ;(host.panelSettings as any).targetTexture = { width: 1920, height: 1080 }
        const runtime = startStandalone()
        expect(runtime.oj.stage).toEqual({ width: 1920, height: 1080, pixelRatio: 1 })
    })

    it("follows a RenderTexture assigned after the game started", () => {
        const runtime = startStandalone()
        host.step(0)
        ;(host.panelSettings as any).targetTexture = { width: 1024, height: 768 }
        host.step(16)
        expect(runtime.oj.stage).toEqual({ width: 1024, height: 768, pixelRatio: 1 })
    })

    it("divides a RenderTexture by the pixel ratio the panel is scaled by", () => {
        host = fakeHost({ width: 640, height: 480, dpr: 2 })
        ;(host.panelSettings as any).targetTexture = { width: 1920, height: 1080 }
        const runtime = startStandalone()
        expect(host.panelSettings.scale).toBe(2)
        expect(runtime.oj.stage).toEqual({ width: 960, height: 540, pixelRatio: 2 })
    })

    it("reads nothing from an unassigned RenderTexture, so Play logs no red line", () => {
        // The Game view: the PanelSettings' targetTexture is unassigned, and
        // the bridge hands over Unity's fake null rather than null.
        bridgeLog.length = 0
        host = fakeHost({ width: 640, height: 480 })
        ;(host.panelSettings as any).targetTexture = unityObject(null)
        const runtime = startStandalone()
        host.step(0)
        host.step(16)
        expect(bridgeLog).toEqual([])
        expect(runtime.oj.stage).toEqual({ width: 640, height: 480, pixelRatio: 1 })
    })

    it("sizes the stage from a RenderTexture that came over the bridge", () => {
        bridgeLog.length = 0
        host = fakeHost({ width: 640, height: 480 })
        ;(host.panelSettings as any).targetTexture = unityObject({ width: 1920, height: 1080 })
        const runtime = startStandalone()
        expect(runtime.oj.stage).toEqual({ width: 1920, height: 1080, pixelRatio: 1 })
        expect(bridgeLog).toEqual([])
    })

    it("joins the existing run rather than starting a second one", () => {
        const first = startStandalone()
        expect(startStandalone()).toBe(first)
    })

    it("disposes on teardown, so a hot reload does not leave the old clock running", () => {
        startStandalone()
        expect(getCurrentRuntime()).not.toBeNull()
        for (const fn of host.teardowns) fn()
        expect(getCurrentRuntime()).toBeNull()
    })

    it("says what is wrong when there is no host at all", () => {
        delete (globalThis as any).__root
        expect(() => startStandalone()).toThrow(/__root/)
    })
})
