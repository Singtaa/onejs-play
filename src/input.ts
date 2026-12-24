/**
 * The container's input backend.
 *
 * This is NOT a second input API. Games call onejs-unity's `input`, the same
 * one a normal OneJS project uses, so game code reads identically here and
 * after eject. That module normally reads UnityEngine's InputBridge through CS,
 * which the container shadows, so this supplies the same methods from browser
 * events instead. See onejs-unity/input/backend.ts for the seam.
 *
 *     import { input, setInputBackend } from "onejs-unity/input"
 *     import { createContainerInput } from "ojplay/container"
 *
 *     const container = createContainerInput()
 *     setInputBackend(container.backend)
 *     // adapter pushes browser events into container.sink
 *     // game calls input.keyboard.wasKeyPressed("Space")
 *
 * FIVE THINGS WORTH KNOWING
 *
 * 1. Edges are frame numbers, not booleans cleared each frame. A key pressed
 *    and released inside one frame reports both pressed and released, and OS
 *    auto-repeat does not re-fire pressed.
 *
 * 2. The sink speaks DOM, the backend speaks Unity. Events arrive as
 *    KeyboardEvent.code and MouseEvent.button; queries arrive as Unity key
 *    names and Unity button bits. Translation happens once, on ingestion.
 *
 * 3. Positions are reported as the adapter delivers them: CSS pixels of the
 *    canvas, which are the stage's logical pixels, the same numbers a pointer
 *    event carries.
 *
 * 4. Events are queued and applied at the frame boundary, not when they arrive.
 *    A browser delivers a keydown whenever it likes, including between frames.
 *    Applying it immediately stamps it with the frame that is already ending,
 *    so by the time game logic runs it reads as last frame's press and
 *    wasKeyPressed is false. Queuing makes a frame see exactly the events that
 *    arrived since the previous one, whenever they happened to land.
 *
 * 5. The drain keeps the order. Every key that goes down in it is also listed,
 *    in arrival order, for GetKeysPressed: the per-key records say only that a
 *    key went down this frame, so letters typed inside one slow frame would
 *    otherwise reach a game in whatever order it asked about them.
 */

import { keyNameFromDomCode, type InputBackend } from "onejs-unity/input"
import { Gamepads, type GamepadSource } from "./gamepad"
import type { PressProbe } from "./over-ui"

/** Modifier bits, matching InputBridge.GetModifiers. */
const MOD_SHIFT = 1
const MOD_CTRL = 2
const MOD_ALT = 4
const MOD_META = 8

/**
 * DOM MouseEvent.button to Unity's button bit.
 *
 * These disagree twice: DOM calls 1 the auxiliary (middle) button and 2 the
 * secondary (right), then 3 back and 4 forward, while Unity's mask is left,
 * right, middle, forward, back. Mapping straight through would silently swap
 * middle and right click, or the two side buttons.
 */
const DOM_BUTTON_TO_BIT: readonly number[] = [0, 2, 1, 4, 3]

const MODIFIER_KEYS: Record<string, number> = {
    LeftShift: MOD_SHIFT, RightShift: MOD_SHIFT,
    LeftCtrl: MOD_CTRL, RightCtrl: MOD_CTRL,
    LeftAlt: MOD_ALT, RightAlt: MOD_ALT,
    LeftMeta: MOD_META, RightMeta: MOD_META,
}

interface KeyRecord {
    down: boolean
    downFrame: number
    upFrame: number
}

const NEVER: Readonly<KeyRecord> = { down: false, downFrame: -1, upFrame: -1 }

/**
 * A misspelled key is never down, which reads as a control that does nothing.
 * Unity's InputBridge says so; this says so too, once per name.
 */
const unknownKeys = new Set<string>()
function warnUnknownKey(query: string): void {
    if (unknownKeys.has(query)) return
    unknownKeys.add(query)
    console.warn(`[oj] "${query}" is not a key name. Use a letter ("W"), a Unity name ("Space", "LeftArrow") or a DOM code ("KeyW", "ArrowLeft").`)
}

/** Browser events go in here. Codes are DOM codes; buttons are DOM button indices. */
/**
 * One finger, for as long as it is down plus the frame it lifts on.
 *
 * fingerId is a small stable index rather than the browser's pointerId, because
 * that is what Unity's API means by it and what a game will use to key state to
 * a finger. The browser's id is kept only to match up later events.
 */
interface TouchRecord {
    fingerId: number
    pointerId: number
    x: number
    y: number
    prevX: number
    prevY: number
    deltaX: number
    deltaY: number
    phase: number
    beganFrame: number
    /** -1 while still down. */
    endedFrame: number
    canceled: boolean
    /** Whether it came down on UI that answers presses (over-ui.ts), for its whole life. */
    overUI: boolean
}

/** Unity's TouchPhase order, which onejs-unity maps back to names. */
const PHASE_BEGAN = 0, PHASE_MOVED = 1, PHASE_STATIONARY = 2, PHASE_ENDED = 3, PHASE_CANCELED = 4

/**
 * How the page locks the pointer, installed by the adapter (adapter.ts) as it
 * installs the share seam. `request` must be called inside a press, or the
 * browser refuses; the answer arrives later, as `pointerLocked`.
 */
export interface PointerLockHost {
    request(): void
    exit(): void
}

export interface InputSink {
    keyDown(code: string): void
    keyUp(code: string): void
    pointerMove(viewportX: number, viewportY: number): void
    /**
     * A movement with the pointer held in place, as a locked pointer reports
     * it (`movementX`, `movementY`): it adds to the delta and leaves the
     * position where the lock froze it.
     */
    pointerMoveBy(deltaX: number, deltaY: number): void
    pointerDown(button: number, viewportX?: number, viewportY?: number): void
    pointerUp(button: number, viewportX?: number, viewportY?: number): void
    wheel(deltaX: number, deltaY: number): void
    /**
     * A finger, identified by the browser's pointerId.
     *
     * Separate from pointerDown even though a touch drives the pointer path
     * too, because they answer different questions. UI Toolkit needs the
     * pointer so a tap can press a button; a game needs the touch so it can
     * tell two fingers apart. Unity behaves the same way: a touch moves the
     * mouse as well as appearing in Input.touches.
     */
    touchDown(pointerId: number, viewportX: number, viewportY: number): void
    touchMove(pointerId: number, viewportX: number, viewportY: number): void
    touchUp(pointerId: number, viewportX: number, viewportY: number, canceled?: boolean): void
    /**
     * A press the browser has just granted user activation for: a keydown, a
     * mouse button going down or coming up, a finger or pen lifting
     * (adapter.ts). Its frame is the one in which share.ts may ask the browser
     * for the share sheet or the clipboard.
     */
    activate(): void
    /** The page's pointer lock, or null where it has none (a phone, a host with no DOM). */
    setPointerLock(host: PointerLockHost | null): void
    /** The browser said the pointer is locked to the game, or no longer is. */
    pointerLocked(locked: boolean): void
    /**
     * A press's pointer, a pointerdown's `pointerType`: "mouse", "touch" or
     * "pen" (anything else is ignored). `input.pointerType` reads the last.
     */
    pointerType(type: string): void
    /**
     * What `input.pointerType` reads before any press: the page's guess at its
     * device ("(pointer: coarse)"), or null for "mouse".
     */
    setPointerGuess(guess: (() => "mouse" | "touch") | null): void
    /** How to ask the page for its gamepads, once a frame (gamepad.ts), or null where it has none to ask for. */
    setGamepads(source: GamepadSource | null): void
    /**
     * Focus was lost, so release everything held.
     *
     * Without this, alt-tabbing while holding a key leaves it held forever,
     * because the matching keyup goes to whatever took focus.
     */
    blur(): void
}

export interface ContainerInput {
    /** Where the adapter pushes browser events. */
    readonly sink: InputSink
    /** Hand this to onejs-unity's setInputBackend. */
    readonly backend: InputBackend
    /** Call once per frame, before game logic. */
    beginFrame(): void
    /**
     * Whether this frame saw a press that grants user activation (share.ts):
     * one applied at this frame's boundary, or one waiting for the next. The
     * second is a press a Button's onClick answers before the container's
     * frame drains it, since Unity's loop and the container's are two
     * callbacks of one animation frame, in either order.
     */
    activated(): boolean
    /** Clears everything. For hot reload and game restart. */
    reset(): void
}

export interface ContainerInputOptions {
    /**
     * Whether a press at a stage point is the UI's (over-ui.ts). Asked once
     * per press, as it is applied. Without one, nothing is over UI.
     */
    overUI?: PressProbe | null
}

class ContainerInputImpl implements ContainerInput, InputSink {
    private _keys = new Map<string, KeyRecord>()
    private _frame = 0
    private _downCount = 0
    private _lastPressFrame = -1
    private _modifiers = 0
    /** Keys that went down this frame, in the order they did. See note 5. */
    private _pressedInOrder: string[] = []
    private _activationFrame = -1
    private _activationsQueued = 0

    private _lockHost: PointerLockHost | null = null
    /** A lock() asked for outside a press, waiting for the next one. */
    private _lockArmed = false
    private _locked = false

    /** The last press's pointer, kept across a restart: the device has not changed. */
    private _pointerType: "mouse" | "touch" | "pen" | null = null
    private _pointerGuess: (() => "mouse" | "touch") | null = null

    private readonly _pads = new Gamepads()

    private _buttons = 0
    /** Whether the press now held began on UI; meaningful while a button is down. */
    private _pressOverUI = false
    private _buttonDownFrame = new Int32Array(5).fill(-1)
    private _buttonUpFrame = new Int32Array(5).fill(-1)

    /** Events waiting for the next frame boundary. See note 4 above. */
    private _queue: Array<() => void> = []

    private _pointerX = 0
    private _pointerY = 0

    // Movement and scroll accumulate between frames, then read as one delta.
    private _accumDeltaX = 0
    private _accumDeltaY = 0
    private _deltaX = 0
    private _deltaY = 0
    private _touches: TouchRecord[] = []

    private _accumScrollX = 0
    private _accumScrollY = 0
    private _scrollX = 0
    private _scrollY = 0

    constructor(private readonly _probe: PressProbe | null = null) {}

    get sink(): InputSink {
        return this
    }

    private _overUI(x: number, y: number): boolean {
        return this._probe === null ? false : this._probe(x, y)
    }

    // ingestion

    keyDown(code: string): void {
        this._queue.push(() => this._applyKeyDown(code))
    }

    keyUp(code: string): void {
        this._queue.push(() => this._applyKeyUp(code))
    }

    touchDown(pointerId: number, viewportX: number, viewportY: number): void {
        this._queue.push(() => this._applyTouchDown(pointerId, viewportX, viewportY))
    }

    touchMove(pointerId: number, viewportX: number, viewportY: number): void {
        this._queue.push(() => this._applyTouchMove(pointerId, viewportX, viewportY))
    }

    touchUp(pointerId: number, viewportX: number, viewportY: number, canceled = false): void {
        this._queue.push(() => this._applyTouchUp(pointerId, viewportX, viewportY, canceled))
    }

    pointerMove(viewportX: number, viewportY: number): void {
        this._queue.push(() => this._applyPointerMove(viewportX, viewportY))
    }

    pointerMoveBy(deltaX: number, deltaY: number): void {
        this._queue.push(() => { this._accumDeltaX += deltaX; this._accumDeltaY += deltaY })
    }

    pointerDown(button: number, viewportX?: number, viewportY?: number): void {
        this._queue.push(() => this._applyPointerButton(button, true, viewportX, viewportY))
    }

    pointerUp(button: number, viewportX?: number, viewportY?: number): void {
        this._queue.push(() => this._applyPointerButton(button, false, viewportX, viewportY))
    }

    wheel(deltaX: number, deltaY: number): void {
        this._queue.push(() => { this._accumScrollX += deltaX; this._accumScrollY += deltaY })
    }

    blur(): void {
        this._queue.push(() => this._applyBlur())
    }

    activate(): void {
        // Now, inside the browser's own event: the one place a lock armed
        // outside a press can be granted.
        if (this._lockArmed) this._requestLock()
        this._activationsQueued++
        this._queue.push(() => {
            this._activationsQueued--
            this._activationFrame = this._frame
        })
    }

    activated(): boolean {
        return this._activationFrame === this._frame || this._activationsQueued > 0
    }

    setPointerLock(host: PointerLockHost | null): void {
        this._lockHost = host
        if (host === null) {
            this._lockArmed = false
            this._locked = false
        }
    }

    pointerLocked(locked: boolean): void {
        this._queue.push(() => { this._locked = locked })
    }

    pointerType(type: string): void {
        if (type !== "mouse" && type !== "touch" && type !== "pen") return
        this._queue.push(() => { this._pointerType = type })
    }

    setPointerGuess(guess: (() => "mouse" | "touch") | null): void {
        this._pointerGuess = guess
    }

    setGamepads(source: GamepadSource | null): void {
        this._pads.setSource(source)
    }

    /**
     * In a press's frame the browser still grants the press's activation
     * (share.ts has the windows measured), so the lock is asked at once;
     * outside one it waits for the next press, which is what a cart calling
     * lock() from a menu or on load wants.
     */
    private _lock(): void {
        if (this._lockHost === null) return
        if (this.activated()) this._requestLock()
        else this._lockArmed = true
    }

    private _requestLock(): void {
        this._lockArmed = false
        this._lockHost?.request()
    }

    private _unlock(): void {
        this._lockArmed = false
        if (this._locked) this._lockHost?.exit()
    }

    // applied at the frame boundary

    private _applyKeyDown(code: string): void {
        const name = keyNameFromDomCode(code)
        if (name === null) return
        const key = this._record(name)
        // Ignore OS auto-repeat, which would make pressed() true every frame.
        if (key.down) return
        key.down = true
        key.downFrame = this._frame
        this._pressedInOrder.push(name)
        this._downCount++
        this._lastPressFrame = this._frame
        const bit = MODIFIER_KEYS[name]
        if (bit !== undefined) this._modifiers |= bit
    }

    private _applyKeyUp(code: string): void {
        const name = keyNameFromDomCode(code)
        if (name === null) return
        const key = this._keys.get(name)
        // An up with no down means the key went down while something else had
        // focus. Reporting a release would fire an action the player never
        // started.
        if (key === undefined || !key.down) return
        key.down = false
        key.upFrame = this._frame
        this._downCount--
        this._recomputeModifiers()
    }

    private _applyPointerMove(viewportX: number, viewportY: number): void {
        this._accumDeltaX += viewportX - this._pointerX
        this._accumDeltaY += viewportY - this._pointerY
        this._pointerX = viewportX
        this._pointerY = viewportY
    }

    /**
     * A press or a release places the pointer where it happened without counting
     * the jump as movement. Chrome can send pointerdown with no pointermove before
     * it, so the pointer was still wherever it was last seen ((0, 0) on a fresh
     * page, or where the last finger lifted), and a drag-to-look camera was flung
     * by that whole distance on its first drag (the Gunyard session, 6 Nov).
     */
    private _applyPointerButton(button: number, down: boolean, viewportX?: number, viewportY?: number): void {
        if (viewportX !== undefined && viewportY !== undefined) {
            this._pointerX = viewportX
            this._pointerY = viewportY
        }
        const bit = DOM_BUTTON_TO_BIT[button]
        if (bit === undefined) return
        if (down) {
            // The first button down starts the press; another joining it is the same press.
            if (this._buttons === 0) this._pressOverUI = this._overUI(this._pointerX, this._pointerY)
            this._buttons |= 1 << bit
            this._buttonDownFrame[bit] = this._frame
        } else {
            this._buttons &= ~(1 << bit)
            this._buttonUpFrame[bit] = this._frame
        }
    }

    private _findTouch(pointerId: number): TouchRecord | undefined {
        return this._touches.find((t) => t.pointerId === pointerId)
    }

    private _applyTouchDown(pointerId: number, viewportX: number, viewportY: number): void {
        if (this._findTouch(pointerId) !== undefined) return
        // Smallest free index, so lifting one finger and putting it back down
        // reuses the id a game may already have keyed state to, which is what
        // Unity does.
        let fingerId = 0
        while (this._touches.some((t) => t.fingerId === fingerId)) fingerId++
        this._touches.push({
            fingerId, pointerId,
            x: viewportX, y: viewportY, prevX: viewportX, prevY: viewportY, deltaX: 0, deltaY: 0,
            phase: PHASE_BEGAN, beganFrame: this._frame, endedFrame: -1, canceled: false,
            overUI: this._overUI(viewportX, viewportY),
        })
    }

    private _applyTouchMove(pointerId: number, viewportX: number, viewportY: number): void {
        const touch = this._findTouch(pointerId)
        if (touch === undefined || touch.endedFrame !== -1) return
        touch.x = viewportX
        touch.y = viewportY
    }

    private _applyTouchUp(pointerId: number, viewportX: number, viewportY: number, canceled: boolean): void {
        const touch = this._findTouch(pointerId)
        if (touch === undefined || touch.endedFrame !== -1) return
        touch.x = viewportX
        touch.y = viewportY
        touch.canceled = canceled
        // A tap shorter than a frame arrives with its down and its up in the
        // same drain. Reporting it as ended straight away would mean a game
        // watching for began never sees the tap at all, so the end waits a
        // frame and the touch is reported as began first.
        touch.endedFrame = touch.beganFrame === this._frame ? this._frame + 1 : this._frame
    }

    private _applyBlur(): void {
        // A finger whose pointerup went to whatever took focus would otherwise
        // stay down forever, exactly as a held key would.
        for (const t of this._touches) {
            if (t.endedFrame === -1) { t.canceled = true; t.endedFrame = this._frame }
        }
        for (const key of this._keys.values()) {
            if (!key.down) continue
            key.down = false
            key.upFrame = this._frame
        }
        this._downCount = 0
        this._modifiers = 0
        for (let bit = 0; bit < 5; bit++) {
            if ((this._buttons & (1 << bit)) === 0) continue
            this._buttonUpFrame[bit] = this._frame
        }
        this._buttons = 0
    }

    // driving

    beginFrame(): void {
        this._frame++
        this._pressedInOrder = []
        // Drain first, so everything that arrived since the last boundary is
        // stamped with the frame about to run rather than the one just ended.
        if (this._queue.length > 0) {
            const pending = this._queue
            this._queue = []
            for (const apply of pending) apply()
        }
        this._deltaX = this._accumDeltaX
        this._deltaY = this._accumDeltaY
        this._accumDeltaX = 0
        this._accumDeltaY = 0
        this._scrollX = this._accumScrollX
        this._scrollY = this._accumScrollY
        this._accumScrollX = 0
        this._accumScrollY = 0
        this._advanceTouches()
        this._pads.poll()
    }

    reset(): void {
        this._pads.stopRumbles()
        this._queue = []
        this._activationFrame = -1
        this._activationsQueued = 0
        // A restarted game starts with the pointer free, as a new page would.
        this._unlock()
        this._locked = false
        this._touches = []
        this._keys.clear()
        this._pressedInOrder = []
        this._downCount = 0
        this._lastPressFrame = -1
        this._modifiers = 0
        this._buttons = 0
        this._pressOverUI = false
        this._buttonDownFrame.fill(-1)
        this._buttonUpFrame.fill(-1)
        this._pointerX = 0
        this._pointerY = 0
        this._accumDeltaX = 0
        this._accumDeltaY = 0
        this._deltaX = 0
        this._deltaY = 0
        this._accumScrollX = 0
        this._accumScrollY = 0
        this._scrollX = 0
        this._scrollY = 0
    }

    // the backend onejs-unity reads

    get backend(): InputBackend {
        return {
            GetKeyDown: (key: string) => this._peek(key).down,
            GetKeyPressed: (key: string) => this._peek(key).downFrame === this._frame,
            GetKeyReleased: (key: string) => this._peek(key).upFrame === this._frame,
            GetAnyKeyDown: () => this._downCount > 0,
            GetAnyKeyPressed: () => this._lastPressFrame === this._frame,
            GetKeysPressed: () => this._pressedInOrder.join(","),
            GetModifiers: () => this._modifiers,

            GetMousePositionX: () => this._pointerX,
            GetMousePositionY: () => this._pointerY,
            GetMouseDeltaX: () => this._deltaX,
            GetMouseDeltaY: () => this._deltaY,
            GetScrollX: () => this._scrollX,
            GetScrollY: () => this._scrollY,
            GetMouseButtons: () => this._buttons,
            GetMouseButtonsPressed: () => this._buttonMask(this._buttonDownFrame),
            GetMouseButtonsReleased: () => this._buttonMask(this._buttonUpFrame),

            GetGamepadCount: () => this._pads.count,
            IsGamepadConnected: (i: number) => i >= 0 && i < this._pads.count,
            GetGamepadButtons: (i: number) => this._pads.held(i),
            GetGamepadButtonsPressed: (i: number) => this._pads.pressed(i),
            GetGamepadButtonsReleased: (i: number) => this._pads.released(i),
            GetLeftStickX: (i: number) => this._pads.stick(i, 0),
            GetLeftStickY: (i: number) => this._pads.stick(i, 1),
            GetRightStickX: (i: number) => this._pads.stick(i, 2),
            GetRightStickY: (i: number) => this._pads.stick(i, 3),
            GetLeftTrigger: (i: number) => this._pads.leftTrigger(i),
            GetRightTrigger: (i: number) => this._pads.rightTrigger(i),
            // None of these is an error with no pad there: a pause menu calls
            // them whether or not one is.
            SetRumble: (i: number, low: number, high: number) => this._pads.rumble(i, low, high),
            StopRumble: (i: number) => this._pads.stopRumble(i),
            PauseHaptics: () => this._pads.pauseHaptics(),
            ResumeHaptics: () => this._pads.resumeHaptics(),
            GetTouchCount: () => this._touches.length,
            GetTouchFingerId: (i: number) => this._touches[i]?.fingerId ?? -1,
            GetTouchPositionX: (i: number) => this._touches[i]?.x ?? 0,
            GetTouchPositionY: (i: number) => this._touches[i]?.y ?? 0,
            GetTouchDeltaX: (i: number) => this._touches[i]?.deltaX ?? 0,
            GetTouchDeltaY: (i: number) => this._touches[i]?.deltaY ?? 0,
            GetTouchPhase: (i: number) => this._touches[i]?.phase ?? PHASE_ENDED,
            // A held press answers where it began; with nothing held, where the pointer is now.
            IsMouseOverUI: () => this._buttons !== 0 ? this._pressOverUI : this._overUI(this._pointerX, this._pointerY),
            GetTouchOverUI: (i: number) => this._touches[i]?.overUI ?? false,
            LockMouse: () => this._lock(),
            UnlockMouse: () => this._unlock(),
            IsMouseLocked: () => this._locked,
            GetPointerType: () => this._pointerType ?? this._pointerGuess?.() ?? "mouse",
        }
    }

    // internals

    private _record(name: string): KeyRecord {
        let key = this._keys.get(name)
        if (key === undefined) {
            key = { down: false, downFrame: -1, upFrame: -1 }
            this._keys.set(name, key)
        }
        return key
    }

    /**
     * Looks a key up without creating a record, so a game polling computed key
     * names cannot grow the table. Queries arrive in Unity spelling and may use
     * any accepted alias, so they resolve through the same table InputBridge uses.
     */
    private _peek(query: string): Readonly<KeyRecord> {
        // The same spellings the events arrive in, so "KeyW" and "ArrowUp" work
        // as well as "W" and "UpArrow".
        const name = keyNameFromDomCode(query)
        if (name === null) {
            warnUnknownKey(query)
            return NEVER
        }
        return this._keys.get(name) ?? NEVER
    }

    private _recomputeModifiers(): void {
        let mods = 0
        for (const [name, bit] of Object.entries(MODIFIER_KEYS)) {
            if (this._keys.get(name)?.down) mods |= bit
        }
        this._modifiers = mods
    }

    private _buttonMask(frames: Int32Array): number {
        let mask = 0
        for (let bit = 0; bit < 5; bit++) {
            if (frames[bit] === this._frame) mask |= 1 << bit
        }
        return mask
    }

    /**
     * Advances every touch to the phase this frame should report.
     *
     * Runs after the queue drains, so it sees everything that arrived since the
     * last boundary. A touch that ended is reported once, on the frame it
     * ended, and is gone the next: that is what lets a game handle a lift by
     * checking the phase rather than by diffing two frames of touch lists.
     */
    private _advanceTouches(): void {
        for (let i = this._touches.length - 1; i >= 0; i--) {
            const t = this._touches[i]!
            if (t.endedFrame !== -1 && t.endedFrame < this._frame) {
                this._touches.splice(i, 1)
                continue
            }
            t.deltaX = t.x - t.prevX
            t.deltaY = t.y - t.prevY
            t.prevX = t.x
            t.prevY = t.y

            if (t.endedFrame === this._frame) t.phase = t.canceled ? PHASE_CANCELED : PHASE_ENDED
            else if (t.beganFrame === this._frame) t.phase = PHASE_BEGAN
            else if (t.deltaX !== 0 || t.deltaY !== 0) t.phase = PHASE_MOVED
            else t.phase = PHASE_STATIONARY
        }
    }
}

export function createContainerInput(options: ContainerInputOptions = {}): ContainerInput {
    return new ContainerInputImpl(options.overUI ?? null)
}
