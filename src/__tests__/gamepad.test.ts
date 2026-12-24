import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { input, setInputBackend } from "onejs-unity/input"
import { createDomInputAdapter } from "../adapter"
import { createContainerInput, type ContainerInput } from "../input"

type Raw = { index: number, id: string, connected: boolean, mapping: string, axes: number[], buttons: { pressed: boolean, value: number }[], vibrationActuator: any }

/** A pad in the browser's standard layout, with nothing held. */
const pad = (over: Partial<Raw> = {}): Raw => ({
    index: 0, id: "Pad", connected: true, mapping: "standard", axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })),
    vibrationActuator: { playEffect: vi.fn(async () => "complete") }, ...over,
})
const hold = (p: Raw, button: number, value = 1) => { p.buttons[button] = { pressed: value > 0, value } }

let plugged: (Raw | null)[]
let c: ContainerInput

beforeEach(() => {
    plugged = []
    c = createContainerInput()
    c.sink.setGamepads(() => plugged as any)
    setInputBackend(c.backend)
})
afterEach(() => { setInputBackend(null); vi.restoreAllMocks(); vi.useRealTimers() })

const frame = () => c.beginFrame()

describe("a page's gamepad", () => {
    it("is null with none there, and the first one connected, whichever slot the browser gave it", () => {
        frame()
        expect(input.gamepad).toBeNull()
        plugged = [null, null, pad({ index: 2 })]
        frame()
        expect(input.gamepad).not.toBeNull()
        expect(input.gamepads).toHaveLength(1)
        plugged[2]!.connected = false
        frame()
        expect(input.gamepad).toBeNull()
    })

    it.each([
        [0, "south"], [1, "east"], [2, "west"], [3, "north"], [4, "lb"], [5, "rb"], [8, "select"], [9, "start"],
        [10, "l3"], [11, "r3"], [12, "dpadUp"], [13, "dpadDown"], [14, "dpadLeft"], [15, "dpadRight"],
    ])("reads the browser's button %i as %s and as nothing else", (button, name) => {
        const p = pad()
        plugged = [p]
        hold(p, button)
        frame()
        const names = ["south", "east", "west", "north", "lb", "rb", "select", "start", "l3", "r3", "dpadUp", "dpadDown", "dpadLeft", "dpadRight"]
        expect(names.filter((n) => input.gamepad!.isButtonDown(n))).toEqual([name])
    })

    it("says a press and a release for one frame each", () => {
        const p = pad()
        plugged = [p]
        frame()
        hold(p, 0)
        frame()
        expect([input.gamepad!.wasButtonPressed("a"), input.gamepad!.isButtonDown("a"), input.gamepad!.wasButtonReleased("a")]).toEqual([true, true, false])
        frame()
        expect([input.gamepad!.wasButtonPressed("a"), input.gamepad!.isButtonDown("a"), input.gamepad!.wasButtonReleased("a")]).toEqual([false, true, false])
        hold(p, 0, 0)
        frame()
        expect([input.gamepad!.wasButtonPressed("a"), input.gamepad!.isButtonDown("a"), input.gamepad!.wasButtonReleased("a")]).toEqual([false, false, true])
        frame()
        expect(input.gamepad!.wasButtonReleased("a")).toBe(false)
    })

    it("counts the press a browser first shows the pad with", () => {
        const p = pad()
        hold(p, 9)
        plugged = [p]
        frame()
        expect(input.gamepad!.wasButtonPressed("start")).toBe(true)
    })

    it("has up as +y on both sticks, and no -0 at rest", () => {
        plugged = [pad({ axes: [0, -1, 1, 0] })]
        frame()
        expect(input.gamepad!.leftStick).toEqual({ x: 0, y: 1 })
        expect(input.gamepad!.rightStick).toEqual({ x: 1, y: 0 })
        plugged = [pad()]
        frame()
        expect(input.gamepad!.leftStick).toEqual({ x: 0, y: 0 })
    })

    it("keeps Unity's dead zone, over the stick's length", () => {
        plugged = [pad({ axes: [0.08, 0.09, 0.525, 0] })]
        frame()
        expect(input.gamepad!.leftStick).toEqual({ x: 0, y: 0 })
        expect(input.gamepad!.rightStick.x).toBeCloseTo(0.5, 5)
        // Each axis alone is inside the zone, and the stick is not.
        plugged = [pad({ axes: [0.12, -0.12, 1, 1] })]
        frame()
        expect(input.gamepad!.leftStick.x).toBeGreaterThan(0)
        expect(input.gamepad!.leftStick.y).toBeGreaterThan(0)
        expect(Math.hypot(input.gamepad!.rightStick.x, input.gamepad!.rightStick.y)).toBeCloseTo(1, 5)
    })

    it("reads the triggers as how far they are pulled", () => {
        const p = pad()
        hold(p, 6, 0.25)
        hold(p, 7, 0.75)
        plugged = [p]
        frame()
        expect([input.gamepad!.leftTrigger, input.gamepad!.rightTrigger]).toEqual([0.25, 0.75])
    })

    it("moves a later pad down when the first is unplugged, without a press for what it holds", () => {
        const second = pad({ index: 1 })
        hold(second, 2)
        plugged = [pad(), second]
        frame()
        expect(input.gamepads).toHaveLength(2)
        plugged = [null, second]
        frame()
        expect(input.gamepads).toHaveLength(1)
        expect(input.gamepad!.isButtonDown("x")).toBe(true)
        expect(input.gamepad!.wasButtonPressed("x")).toBe(false)
    })

    it("leaves out a pad whose layout the browser does not know, and says so once", () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
        plugged = [pad({ mapping: "", id: "Odd stick" }), pad({ index: 1 })]
        frame()
        frame()
        expect(input.gamepads).toHaveLength(1)
        expect(warn).toHaveBeenCalledTimes(1)
        expect(warn.mock.calls[0]![0]).toContain("Odd stick")
    })

    it("has none where the page may not ask", () => {
        c.sink.setGamepads(() => { throw new Error("SecurityError") })
        frame()
        expect(input.gamepad).toBeNull()
    })

    it("takes no button held through a restart for a new press", () => {
        const p = pad()
        hold(p, 0)
        plugged = [p]
        frame()
        c.reset()
        frame()
        expect(input.gamepad!.isButtonDown("a")).toBe(true)
        expect(input.gamepad!.wasButtonPressed("a")).toBe(false)
    })
})

describe("rumble", () => {
    const shakes = (p: Raw) => p.vibrationActuator.playEffect.mock.calls.map(([, e]: any) => [e.strongMagnitude, e.weakMagnitude, e.duration > 0])

    it("shakes the strong motor for the low part, and stops when its time is up", () => {
        vi.useFakeTimers()
        const p = pad()
        plugged = [p]
        frame()
        input.gamepad!.rumble(0.8, 0.3, 0.5)
        expect(shakes(p)).toEqual([[0.8, 0.3, true]])
        vi.advanceTimersByTime(500)
        expect(shakes(p).at(-1)).toEqual([0, 0, false])
    })

    it("goes on past the browser's longest effect until it is stopped", () => {
        vi.useFakeTimers()
        const p = pad()
        plugged = [p]
        frame()
        input.gamepad!.rumble(1, 1)
        for (let i = 0; i < 90; i++) { vi.advanceTimersByTime(100); frame() }
        expect(shakes(p)).toHaveLength(3)
        input.gamepad!.stopRumble()
        vi.advanceTimersByTime(9000)
        frame()
        expect(shakes(p)).toHaveLength(4)
    })

    it("holds still while paused and goes on after, and a restart stops it", () => {
        const p = pad()
        plugged = [p]
        frame()
        input.gamepad!.rumble(1, 0.5)
        input.pauseHaptics()
        expect(shakes(p).at(-1)).toEqual([0, 0, false])
        input.resumeHaptics()
        expect(shakes(p).at(-1)).toEqual([1, 0.5, true])
        c.reset()
        expect(shakes(p).at(-1)).toEqual([0, 0, false])
    })

    it("is nothing on a pad that cannot, or that refuses", async () => {
        plugged = [pad({ vibrationActuator: null }), pad({ index: 1, vibrationActuator: { playEffect: async () => { throw new Error("no") } } })]
        frame()
        for (const g of input.gamepads) expect(() => { g.rumble(1, 1); g.stopRumble() }).not.toThrow()
        await Promise.resolve()
    })
})

describe("the page's adapter", () => {
    const page = (navigator: object) => ({ addEventListener() {}, removeEventListener() {}, document: { addEventListener() {}, removeEventListener() {} }, navigator }) as any

    it("asks the page's navigator each frame, and stops when it is taken off", () => {
        const getGamepads = vi.fn(function (this: any) { expect(this).toHaveProperty("getGamepads"); return [pad()] })
        const detach = createDomInputAdapter(c.sink, { view: page({ getGamepads }) })
        frame()
        frame()
        expect(getGamepads).toHaveBeenCalledTimes(2)
        expect(input.gamepad).not.toBeNull()
        detach()
        frame()
        expect(getGamepads).toHaveBeenCalledTimes(2)
        expect(input.gamepad).toBeNull()
    })

    it("has none in a browser with no gamepads", () => {
        createDomInputAdapter(c.sink, { view: page({}) })
        frame()
        expect(input.gamepad).toBeNull()
    })
})
