/**
 * The browser's gamepads, as Unity's InputBridge answers them.
 *
 * A browser tells a page nothing when a button goes down: the page asks, so
 * this asks once a frame (`poll`), and a frame's press is a button that was up
 * at the last. Chrome names no pad at all until its first press, which is a
 * press like any other here.
 *
 * What differs between the two and is made Unity's:
 *   - the list has no holes, so `input.gamepad` is the first one connected,
 *     and one that is unplugged moves the later ones down
 *   - up on a stick is +y
 *   - a stick at rest reads 0: Unity's dead zone, over the stick's length
 *   - only a pad whose layout the browser knows ("standard") is a gamepad, as
 *     Unity's list leaves out a joystick it has no layout for
 */

/** The parts of the DOM's Gamepad read here. */
export interface BrowserGamepad {
    readonly index: number
    readonly id?: string
    readonly connected: boolean
    readonly mapping: string
    readonly axes: readonly number[]
    readonly buttons: readonly { readonly pressed: boolean, readonly value: number }[]
    readonly vibrationActuator?: { playEffect(type: "dual-rumble", effect: object): Promise<unknown>, reset?(): Promise<unknown> } | null
}

/** Asks the page for its gamepads: navigator.getGamepads, holes and all. */
export type GamepadSource = () => ArrayLike<BrowserGamepad | null>

/** The standard layout's button at each index, as InputBridge's bit; the triggers (6 and 7) are read as numbers. */
const BUTTON_BITS: readonly number[] = [
    1, 2, 4, 8,             // south, east, west, north
    16, 32, 0, 0,           // shoulders, triggers
    512, 256,               // select, start
    64, 128,                // the sticks pressed in
    1024, 2048, 4096, 8192, // up, down, left, right
]
const LEFT_TRIGGER = 6, RIGHT_TRIGGER = 7

/** Unity's own defaults: under the first a stick is at rest, and past the second it is all the way. */
const DEADZONE_MIN = 0.125, DEADZONE_MAX = 0.925

/** The browser plays one effect at most this long, so a rumble with no end is asked for again before it runs out. */
const RUMBLE_MS = 5000, RUMBLE_AGAIN_MS = 4000

interface Pad {
    /** The browser's, which stays with the pad while others come and go. */
    index: number
    raw: BrowserGamepad
    held: number
    pressed: number
    released: number
    /** Left x and y, right x and y. */
    sticks: [number, number, number, number]
    rumble: { low: number, high: number, askedAt: number } | null
}

const NO_PADS: readonly (BrowserGamepad | null)[] = []

function stick(x: number, y: number, out: Pad["sticks"], at: 0 | 2): void {
    const length = Math.hypot(x, y)
    const scale = length <= DEADZONE_MIN ? 0 : Math.min(1, (length - DEADZONE_MIN) / (DEADZONE_MAX - DEADZONE_MIN)) / length
    // Adding 0 turns the -0 a still stick's flip gives into 0.
    out[at] = x * scale + 0
    out[at + 1] = -y * scale + 0
}

export class Gamepads {
    private _source: GamepadSource | null = null
    private _pads: Pad[] = []
    private _paused = false
    private _unknown = new Set<string>()

    constructor(private readonly _now: () => number = () => Date.now()) {}

    setSource(source: GamepadSource | null): void {
        this._source = source
        if (source !== null) return
        this.stopRumbles()
        this._pads = []
    }

    /** Reads every pad for the frame about to run. */
    poll(): void {
        if (this._source === null) return
        const found = this._read(this._source)
        const pads: Pad[] = []
        for (let i = 0; i < found.length; i++) {
            const raw = found[i]
            if (!raw?.connected) continue
            if (raw.mapping !== "standard") {
                this._sayUnknown(raw)
                continue
            }
            const pad = this._pads.find((p) => p.index === raw.index)
                ?? { index: raw.index, raw, held: 0, pressed: 0, released: 0, sticks: [0, 0, 0, 0], rumble: null }
            pad.raw = raw
            let held = 0
            for (let b = 0; b < BUTTON_BITS.length; b++) if (raw.buttons[b]?.pressed) held |= BUTTON_BITS[b]!
            pad.pressed = held & ~pad.held
            pad.released = pad.held & ~held
            pad.held = held
            stick(raw.axes[0] ?? 0, raw.axes[1] ?? 0, pad.sticks, 0)
            stick(raw.axes[2] ?? 0, raw.axes[3] ?? 0, pad.sticks, 2)
            if (pad.rumble !== null && !this._paused && this._now() - pad.rumble.askedAt >= RUMBLE_AGAIN_MS) this._play(pad)
            pads.push(pad)
        }
        this._pads = pads
    }

    get count(): number { return this._pads.length }
    held(i: number): number { return this._pads[i]?.held ?? 0 }
    pressed(i: number): number { return this._pads[i]?.pressed ?? 0 }
    released(i: number): number { return this._pads[i]?.released ?? 0 }
    /** Left x and y, then right x and y: 0 to 3. */
    stick(i: number, axis: 0 | 1 | 2 | 3): number { return this._pads[i]?.sticks[axis] ?? 0 }
    leftTrigger(i: number): number { return this._pads[i]?.raw.buttons[LEFT_TRIGGER]?.value ?? 0 }
    rightTrigger(i: number): number { return this._pads[i]?.raw.buttons[RIGHT_TRIGGER]?.value ?? 0 }

    /** Until stopRumble: onejs-unity's gamepad.rumble keeps the time of one that ends. */
    rumble(i: number, low: number, high: number): void {
        const pad = this._pads[i]
        if (pad === undefined) return
        if (low === 0 && high === 0) return this.stopRumble(i)
        pad.rumble = { low, high, askedAt: 0 }
        if (!this._paused) this._play(pad)
    }

    stopRumble(i: number): void {
        const pad = this._pads[i]
        if (pad === undefined || pad.rumble === null) return
        pad.rumble = null
        this._still(pad)
    }

    /** A game that restarts keeps its pads, and a button held through it is no new press. */
    stopRumbles(): void {
        for (let i = 0; i < this._pads.length; i++) this.stopRumble(i)
        this._paused = false
    }

    pauseHaptics(): void {
        this._paused = true
        for (const pad of this._pads) if (pad.rumble !== null) this._still(pad)
    }

    resumeHaptics(): void {
        if (!this._paused) return
        this._paused = false
        for (const pad of this._pads) if (pad.rumble !== null) this._play(pad)
    }

    private _read(source: GamepadSource): ArrayLike<BrowserGamepad | null> {
        // A page that frames a cart without allowing gamepads makes this throw.
        try { return source() } catch { return NO_PADS }
    }

    private _play(pad: Pad): void {
        const { low, high } = pad.rumble!
        pad.rumble!.askedAt = this._now()
        this._ask(() => pad.raw.vibrationActuator?.playEffect("dual-rumble", { duration: RUMBLE_MS, strongMagnitude: low, weakMagnitude: high }))
    }

    private _still(pad: Pad): void {
        this._ask(() => pad.raw.vibrationActuator?.playEffect("dual-rumble", { duration: 0, strongMagnitude: 0, weakMagnitude: 0 }))
    }

    /** A pad that cannot shake is not an error: the game goes on without it. */
    private _ask(effect: () => Promise<unknown> | undefined): void {
        try { effect()?.catch?.(() => {}) } catch { /* no such effect */ }
    }

    private _sayUnknown(raw: BrowserGamepad): void {
        const id = raw.id ?? "a controller"
        if (this._unknown.has(id)) return
        this._unknown.add(id)
        console.warn(`[oj] This browser does not know the layout of "${id}", so input.gamepad leaves it out.`)
    }
}
