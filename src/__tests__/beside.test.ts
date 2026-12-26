import { describe, it, expect, vi } from "vitest"
import { tapInput, giveInput, Missed, FOLLOW_CAP, type FrameRun, type InputCall } from "../beside"
import { createContainerInput } from "../input"
import { createRuntime } from "../runtime"

const run = (at: number, calls: InputCall[] = []): FrameRun => ({ at, dt: 1 / 60, realDt: 1 / 60, calls })

describe("tapInput", () => {
    it("passes everything on and gives each frame's calls once", () => {
        const input = createContainerInput(), tap = tapInput(input.sink)
        tap.sink.keyDown("KeyW")
        expect(tap.take()).toEqual([["keyDown", "KeyW"]])
        expect(tap.take()).toEqual([])
        input.beginFrame()
        expect(input.backend.GetKeyDown!("W")).toBe(true)
    })

    it("says what is held, so a fresh input holds the same without a new press", () => {
        const tap = tapInput(createContainerInput().sink)
        tap.sink.keyDown("KeyW"); tap.sink.keyDown("KeyA"); tap.sink.keyUp("KeyA")
        tap.sink.pointerDown(2, 40, 30); tap.sink.pointerMove(60, 30)
        const next = createContainerInput()
        giveInput(next.sink, JSON.parse(JSON.stringify(tap.held())))
        next.beginFrame()
        next.beginFrame()
        expect(next.backend.GetKeyDown!("W")).toBe(true)
        expect(next.backend.GetKeyPressed!("W")).toBe(false)
        expect(next.backend.GetKeyDown!("A")).toBe(false)
        expect(next.backend.GetMouseButtons!()).toBe(2)
        expect(next.backend.GetMouseButtonsPressed!()).toBe(0)
        expect([next.backend.GetMousePositionX!(), next.backend.GetMouseDeltaX!()]).toEqual([60, 0])
    })

    it("holds nothing after the page lost focus", () => {
        const tap = tapInput(createContainerInput().sink)
        tap.sink.keyDown("KeyW"); tap.sink.blur()
        expect(tap.held()).toEqual([])
    })

    it("leaves out a call it does not know", () => {
        const sink = createContainerInput().sink
        expect(() => giveInput(sink, [["setGamepads", null], ["__proto__"], ["later", 1]])).not.toThrow()
    })
})

describe("Missed", () => {
    const follower = () => ({ run: vi.fn(), late: vi.fn() })

    it("runs what was missed in order, and is live when the last of it is recent", () => {
        const to = follower(), missed = new Missed(to)
        expect(missed.step(1000, () => 0)).toBeNull()
        missed.take([run(400), run(416)])
        // Caught up with what it was sent, which is not the present yet.
        expect(missed.step(1016, () => 0)).toBeNull()
        missed.take([run(1000), run(1016)])
        expect(missed.step(1033, () => 0)).toBe(1016)
        expect(missed.live).toBe(true)
        expect(to.run.mock.calls.map(([f]) => f.at)).toEqual([400, 416, 1000, 1016])
    })

    it("stops at the budget and goes on at the next refresh", () => {
        const to = follower(), missed = new Missed(to)
        let now = 0
        to.run.mockImplementation(() => { now += 25 })
        missed.take([run(1), run(2), run(3)])
        expect(missed.step(10, () => now)).toBeNull()
        expect(to.run).toHaveBeenCalledTimes(2)
        expect(missed.step(20, () => now)).toBe(3)
    })

    it("passes on only the input of a frame that comes after it is live", () => {
        const to = follower(), missed = new Missed(to)
        missed.take([run(1)]); missed.step(2, () => 0)
        missed.take([run(18, [["keyUp", "KeyW"]])])
        expect(to.run).toHaveBeenCalledTimes(1)
        expect(to.late).toHaveBeenCalledWith([["keyUp", "KeyW"]])
    })

    it("goes live from where it is when it cannot catch up, keeping the input", () => {
        const to = follower(), missed = new Missed(to)
        let now = 0
        to.run.mockImplementation(() => { now += 100 })
        missed.take([run(1), run(2, [["keyUp", "KeyW"]])])
        expect(missed.step(500, () => now)).toBeNull()
        now = FOLLOW_CAP + 200
        missed.take([run(3, [["keyDown", "KeyA"]])])
        expect(missed.step(9000, () => now)).toBe(9000)
        expect(to.late.mock.calls.flat()).toEqual([[["keyDown", "KeyA"]]])
    })
})

describe("a cart that follows another", () => {
    /** A cart that rolls while a key is held, and says where it is. */
    const cart = (now = 0) => {
        const runtime = createRuntime({ root: {}, version: "1.0.0", now }), tap = tapInput(runtime.input.sink)
        const ball = { x: 0, speed: 0 }
        runtime.oj.onFrame((dt) => { ball.speed += (runtime.input.backend.GetKeyDown!("W") ? 9 : -4) * dt; ball.x += ball.speed * dt })
        return { runtime, tap, ball }
    }

    it("is where the first is, to the bit, whatever was pressed meanwhile", () => {
        const old = cart()
        old.tap.sink.keyDown("KeyW")
        let at = 0
        const frames: FrameRun[] = []
        const frame = (dt: number, note: boolean) => {
            at += dt * 1000
            const calls = old.tap.take()
            if (note) frames.push({ at, dt, realDt: dt, calls })
            old.runtime.beginFrame(dt, dt)
        }
        for (let i = 0; i < 30; i++) frame(0.016 + (i % 3) * 0.001, false)
        const next = cart(old.runtime.oj.time.now)
        Object.assign(next.ball, old.ball)
        giveInput(next.runtime.input.sink, old.tap.held())
        next.runtime.input.beginFrame()
        for (let i = 0; i < 40; i++) {
            if (i === 9) old.tap.sink.keyUp("KeyW")
            if (i === 21) old.tap.sink.keyDown("KeyW")
            frame(0.016 + (i % 5) * 0.001, true)
        }
        const missed = new Missed({ run: (f) => { giveInput(next.runtime.input.sink, f.calls); next.runtime.beginFrame(f.dt, f.realDt) }, late: () => {} })
        missed.take(JSON.parse(JSON.stringify(frames)))
        expect(missed.step(at + 16, () => 0)).toBe(at)
        expect(next.ball).toEqual(old.ball)
        expect(next.runtime.oj.time.now).toBe(old.runtime.oj.time.now)
    })
})

describe("a runtime for a hand-over", () => {
    it("waits for the first screen's programs without running a frame, and hears a frame's error once", () => {
        let compiling = 1
        const heard: unknown[] = []
        const runtime = createRuntime({ root: {}, version: "1.0.0", pendingCompiles: () => compiling, onFrameError: (e) => heard.push(e) })
        const quiet = vi.spyOn(console, "error").mockImplementation(() => {})
        runtime.oj.onFrame(() => { throw new Error("no such ref") })
        runtime.oj.armFirstDraw()
        expect(runtime.holdFirstDraw(0.016)).toBe(true)
        compiling = 0
        expect(runtime.holdFirstDraw(0.016)).toBe(false)
        expect(runtime.oj.time.frame).toBe(0)
        runtime.beginFrame(0.02); runtime.beginFrame(0.02)
        expect(runtime.oj.time.dt).toBe(0.02)
        expect(heard.map(String)).toEqual(["Error: no such ref"])
        quiet.mockRestore()
    })
})
