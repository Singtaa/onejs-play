/**
 * One cart's new code taking over from its old code, with the old code running all the while.
 *
 * Starting a cart is the cart's own work (a shop's meshes took 480 ms), and nothing else on its
 * thread moves meanwhile. So a host starts the new code in a second document, which has a thread
 * and a container of its own (host/beside.mjs), and this is what the two containers tell each
 * other through it:
 *
 * 1. The running cart LEAVES its state: what a swap keeps anyway, its clock, and what is held
 *    down. It runs on, and from then on sends every frame it runs: how long it was, and the input
 *    it took.
 * 2. The new cart starts from that state, and once its files are in and its programs have drawn,
 *    runs the frames it missed as fast as it can. Input and time are the same, so it arrives
 *    where the old cart is.
 * 3. Caught up, it runs live: both draw the same moment on the same screen refresh, and the host
 *    shows the other document.
 *
 * Everything that crosses is plain data, since the two share no objects.
 */

import type { InputSink } from "./input"

/** One call on the input sink: its name, then its arguments. */
export type InputCall = readonly [name: string, ...args: unknown[]]

/** One frame the running cart ran. */
export interface FrameRun {
    /** When, on the clock every document of the machine shares: `performance.timeOrigin` plus the frame's own time. */
    at: number
    /** The seconds the cart was given, and the seconds that really passed (runtime.ts's TimeState). */
    dt: number
    realDt: number
    /** The input it took at its start, in order. */
    calls: InputCall[]
}

/** What the running cart leaves for its new code. */
export interface Left {
    /** onejs-react's snapshot: component state, and what `useKept` leaves. */
    state: string
    /** The cart's clock, in seconds. */
    now: number
    /** The input that says what is held down and where the pointer is. */
    held: InputCall[]
}

/** The sink's calls that carry what a player did. The rest tell the input about its page, and each document has its own. */
const PLAYED = ["keyDown", "keyUp", "pointerMove", "pointerMoveBy", "pointerDown", "pointerUp", "wheel",
    "touchDown", "touchMove", "touchUp", "pointerType", "pointerLocked", "blur"] as const
type Played = typeof PLAYED[number]

export interface InputTap {
    /** Where the page's events go instead of the cart's own sink: straight through, and noted. */
    readonly sink: InputSink
    /** What a sink that has seen nothing needs, to have the same things held down. */
    held(): InputCall[]
    /** The calls since the last take: what the frame about to run will see. */
    take(): InputCall[]
}

/** Stands between the page's events and a cart's input, noting what is held and what each frame took. */
export function tapInput(to: InputSink): InputTap {
    const keys = new Set<string>()
    const buttons = new Set<number>()
    const touches = new Map<number, [number, number]>()
    let pointer: [number, number] | null = null
    let type: string | null = null
    let locked = false
    let calls: InputCall[] = []

    const note: { [K in Played]: (...args: Parameters<InputSink[K]>) => void } = {
        keyDown: (code) => { keys.add(code) },
        keyUp: (code) => { keys.delete(code) },
        pointerMove: (x, y) => { pointer = [x, y] },
        pointerMoveBy: () => {},
        pointerDown: (button, x, y) => { buttons.add(button); if (x !== undefined && y !== undefined) pointer = [x, y] },
        pointerUp: (button, x, y) => { buttons.delete(button); if (x !== undefined && y !== undefined) pointer = [x, y] },
        wheel: () => {},
        touchDown: (id, x, y) => { touches.set(id, [x, y]) },
        touchMove: (id, x, y) => { if (touches.has(id)) touches.set(id, [x, y]) },
        touchUp: (id) => { touches.delete(id) },
        pointerType: (kind) => { type = kind },
        pointerLocked: (on) => { locked = on },
        blur: () => { keys.clear(); buttons.clear(); touches.clear() },
    }
    const played = Object.fromEntries(PLAYED.map((name) => [name, (...args: unknown[]) => {
        ;(note[name] as (...a: unknown[]) => void)(...args)
        calls.push([name, ...args])
        ;(to[name] as (...a: unknown[]) => void)(...args)
    }])) as unknown as Pick<InputSink, Played>

    return {
        sink: {
            ...played,
            activate: () => to.activate(),
            setPointerLock: (host) => to.setPointerLock(host),
            setPointerGuess: (guess) => to.setPointerGuess(guess),
            setGamepads: (source) => to.setGamepads(source),
        },
        held: () => [
            ...(type === null ? [] : [["pointerType", type] as const]),
            // A press places the pointer without moving it, so a held button says where it is,
            // and a pointer that is only resting is moved there before the cart's first frame.
            ...(pointer === null ? [] : [["pointerMove", ...pointer] as const]),
            ...(locked ? [["pointerLocked", true] as const] : []),
            ...[...buttons].map((button) => ["pointerDown", button, ...(pointer ?? [])] as const),
            ...[...touches].map(([id, [x, y]]) => ["touchDown", id, x, y] as const),
            ...[...keys].map((code) => ["keyDown", code] as const),
        ],
        take: () => {
            const taken = calls
            calls = []
            return taken
        },
    }
}

/** Hands a sink the calls another document's took. An unknown one is left out: the two may be different builds. */
export function giveInput(to: InputSink, calls: readonly InputCall[]): void {
    for (const [name, ...args] of calls) {
        if ((PLAYED as readonly string[]).includes(name)) (to[name as Played] as (...a: unknown[]) => void)(...args)
    }
}

/** What running the missed frames needs of the cart. */
export interface Follower {
    /** Runs one frame of the cart. */
    run(frame: FrameRun): void
    /** Input that came with a frame the cart has already run on its own clock. */
    late(calls: readonly InputCall[]): void
}

/** How long one screen refresh may spend on missed frames, in milliseconds. Nobody sees this document yet. */
export const FOLLOW_BUDGET = 40
/** A cart this close to the running one, in milliseconds, is running live. */
const CLOSE = 50
/** A cart whose frames take longer than the frames are never catches up, so after this long, in milliseconds, it runs live from where it is. */
export const FOLLOW_CAP = 3000

/** The frames the new cart has missed, and whether it still runs them or its own clock. */
export class Missed {
    private _frames: FrameRun[] = []
    private _began: number | null = null
    private _lastAt: number | null = null
    /** True once the cart runs on its own clock. */
    live = false

    constructor(private _to: Follower) {}

    /** Frames as the running cart sends them. */
    take(frames: readonly FrameRun[]): void {
        if (this.live) for (const frame of frames) this._to.late(frame.calls)
        else this._frames.push(...frames)
    }

    /**
     * One screen refresh of the new cart, before it is live: runs what it has missed, as much as
     * fits, and answers when the last of it was, on the shared clock, once the cart is live. The
     * caller gives its first own frame the time since then, so not a moment is run twice or left out.
     */
    step(at: number, clock: () => number = () => performance.now()): number | null {
        const started = clock()
        this._began ??= started
        while (this._frames.length > 0 && clock() - started < FOLLOW_BUDGET) {
            const frame = this._frames.shift()!
            this._to.run(frame)
            this._lastAt = frame.at
        }
        const late = started - this._began > FOLLOW_CAP
        if (!late && (this._frames.length > 0 || this._lastAt === null || at - this._lastAt > CLOSE)) return null
        this.live = true
        // Only a cart that never caught up has any left: their time is gone, but a key let go in them is let go.
        for (const frame of this._frames) this._to.late(frame.calls)
        this._frames = []
        return late || this._lastAt === null ? at : this._lastAt
    }
}
