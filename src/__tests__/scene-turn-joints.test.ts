/**
 * `scene.turnJoints` and `scene.readJoints` as the calls they make on OneJS's
 * ModelBridge (tested, drawn, in OneJS's JointTurnsPlayModeTests).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { createScene } from "../models"
import type { Scene } from "../models"
import { HOSTS, missingMember } from "./fake-cs"
import type { Host } from "./fake-cs"

const NEW = ["TurnJoints", "ReadJoints"]
const TURN = new Float32Array([7, 1, 0, 0, 0, 1])

let calls: [string, ...unknown[]][]
let read: Float32Array
let savedCS: unknown
let dispose: () => void

/** A bridge that records, reading joints as `read`; `older` lacks the two calls, as that kind of host does. */
function host(older?: Host) {
    const bridge = new Proxy({}, {
        get(_t, name: string) {
            if (older !== undefined && NEW.includes(name)) return older === "proxy" ? missingMember("OneJS.Models.ModelBridge", name) : undefined
            return (...args: unknown[]) => {
                calls.push([name, ...args])
                return name === "ReadJoints" ? new Int32Array(read.buffer).join(",") : undefined
            }
        },
    })
    ;(globalThis as any).CS = { OneJS: { Models: { ModelBridge: bridge } } }
}

/** What crossed for joints, the question whether the host has them left out. */
const crossed = () => calls.filter((c) => NEW.includes(c[0]) && (c[1] as Float32Array).length > 0)
function scene(): Scene {
    const made = createScene()
    dispose = made.dispose
    return made.scene
}

beforeEach(() => {
    calls = []
    read = new Float32Array(0)
    savedCS = (globalThis as any).CS
    host()
})

afterEach(() => {
    dispose?.()
    ;(globalThis as any).CS = savedCS
})

describe("scene.turnJoints", () => {
    it("asks nothing of a scene that turns no joint", () => {
        scene()
        expect(calls.filter((c) => NEW.includes(c[0]))).toEqual([])
    })

    it("sends each call's array as it is, and nothing for an empty one", () => {
        const s = scene()
        expect(s.canTurnJoints).toBe(true)
        s.turnJoints(TURN)
        s.turnJoints(new Float32Array(0))
        s.turnJoints(TURN)
        expect(crossed()).toEqual([["TurnJoints", TURN], ["TurnJoints", TURN]])
        expect(crossed()[0]![1]).toBe(TURN)
    })

    it("refuses anything but whole turns", () => {
        const s = scene()
        expect(() => s.turnJoints(new Float32Array(7))).toThrow(/six numbers a turn/)
        expect(() => s.turnJoints([7, 1, 0, 0, 0, 1] as any)).toThrow(/Float32Array/)
        expect(crossed()).toEqual([])
    })

    it.each(HOSTS)("does nothing on a host without it (%s)", (older) => {
        host(older)
        const s = scene()
        expect(s.canTurnJoints).toBe(false)
        s.turnJoints(TURN)
        expect(Array.from(s.readJoints(new Float32Array([7, 1]), new Float32Array(8).fill(9)))).toEqual([0, 0, 0, 0, 0, 0, 0, 9])
        expect(crossed()).toEqual([])
    })
})

describe("scene.readJoints", () => {
    it("fills out with the numbers exactly, and returns it", () => {
        const s = scene()
        read = new Float32Array([0.1, -2.5, 1e-7, 0, -0, Math.SQRT1_2, Math.SQRT1_2])
        const asks = new Float32Array([7, 1]), out = new Float32Array(9).fill(5)
        expect(s.readJoints(asks, out)).toBe(out)
        expect(out).toEqual(new Float32Array([...read, 5, 5]))
        expect(crossed()).toEqual([["ReadJoints", asks]])
    })

    it("refuses an out too short, and half an ask", () => {
        const s = scene()
        expect(() => s.readJoints(new Float32Array(4), new Float32Array(13))).toThrow(/Float32Array of 14/)
        expect(() => s.readJoints(new Float32Array(3), new Float32Array(20))).toThrow(/two numbers a joint/)
        expect(s.readJoints(new Float32Array(0), new Float32Array(0))).toHaveLength(0)
        expect(crossed()).toEqual([])
    })

    it("reads and turns nothing once the scene is gone", () => {
        const s = scene()
        expect(s.canTurnJoints).toBe(true)
        dispose()
        s.turnJoints(TURN)
        expect(Array.from(s.readJoints(new Float32Array([7, 1]), new Float32Array(7).fill(9)))).toEqual([0, 0, 0, 0, 0, 0, 0])
        expect(crossed()).toEqual([])
    })
})
