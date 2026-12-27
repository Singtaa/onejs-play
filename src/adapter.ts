/**
 * Browser events into the container's input sink.
 *
 * The container creates the input backend and hands it to onejs-unity, but a
 * backend with nothing pushing into it answers "no key is down" forever. This
 * is the half that pushes: it is the only file in ojplay that touches the
 * DOM, and it exists because the container runs inside Unity WebGL, where the
 * bootstrap shares the embedding page's global scope and `document` is the
 * real one.
 *
 *     const input = createContainerInput()
 *     setInputBackend(input.backend)
 *     const detach = createDomInputAdapter(input.sink, { target: canvas })
 *
 * WHY EACH LISTENER IS WHERE IT IS
 *
 * Keys listen on the window rather than the canvas: the canvas can lose focus
 * to any element the page puts on top of it, and a game that stops receiving
 * keys because a div took focus is indistinguishable from a broken game.
 *
 * Pointer positions are measured against the target's rect and reported in CSS
 * pixels, which is the unit the container passes to setViewport and the unit a
 * pointer event carries. Keeping all of them in CSS pixels is what makes input
 * agree with layout at any devicePixelRatio; mixing physical pixels into one
 * side is the classic retina offset bug.
 *
 * blur and visibilitychange both release everything held. Without them,
 * alt-tabbing while holding a key leaves it held forever, because the matching
 * keyup is delivered to whatever took focus.
 *
 * Pointer lock (input.mouse.lock()) is the target's: the input asks for it
 * inside a press through the seam installed here, and the document says when
 * it was granted or let go. While locked, the browser holds clientX and
 * clientY where the lock began, so a movement goes in as movementX and
 * movementY, the only numbers that still move.
 *
 * Unity's WebGL player takes the mouse's position from mousemove alone, and
 * UI Toolkit presses at that position, not at the press's own. A press with no
 * move before it (the mouse resting over the game as it loaded, or a script's
 * bare mousePressed) reached the element under the last move, or Unity's
 * corner on a fresh page. So a mouse or pen press away from the last move
 * sends Unity a mousemove to the press's point first: a pointerdown is
 * dispatched before its compatibility mousedown, which is what Unity reads.
 * The move carries the buttons held before the press, as a real one would,
 * and a touch leaves the mouse's place unknown, since Unity moves its mouse
 * for a finger too, so the next mouse press is always sent. A move that comes
 * after the press in the same frame is press-order.ts's.
 */

import type { InputSink, PointerLockHost } from "./input"
import { claimedAt } from "./claim-keys"
import { setPageHidden } from "./play"
import { keepPressOrder } from "./press-order"
import { setShareBrowser, type ShareData } from "./share"

/**
 * Keys whose browser default would fight the game.
 *
 * Scrolling keys only. A platformer whose jump also scrolls the page is
 * unplayable, and that is the whole list of what needs suppressing.
 *
 * Two deliberate absences. Tab stays live: swallowing it would trap keyboard
 * focus inside the frame and break the page for anyone navigating without a
 * mouse. Backspace stays live too, because suppressing it is a fix for a
 * back-navigation behaviour browsers dropped years ago, and a game with a text
 * field needs it far more than it needs the guard. A cart that wants either,
 * or any other key, claims it (claim-keys.ts).
 */
const PREVENT_DEFAULT_CODES: ReadonlySet<string> = new Set([
    "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
    "PageUp", "PageDown", "Home", "End",
])

/**
 * Space scrolls too, but from its keypress, and it is the one scrolling key
 * that types a character. Cancelling its keydown cancels the keypress with it,
 * and the keypress is where Unity's WebGL text input reads characters, so a
 * focused TextField dropped every space ("a wolf" read "awolf";
 * primoeden-three Mac (2), 15 Dec 2026). Cancelling the keypress instead stops
 * the scroll and still delivers the character (measured in Chrome 159: the
 * page stayed at 0, and the keypress reached its listeners).
 */
const PREVENT_DEFAULT_PRESS_CODES: ReadonlySet<string> = new Set(["Space"])

export interface DomInputOptions {
    /** Element pointer coordinates are measured against. Defaults to the window. */
    target?: any
    /** Where key and focus events are listened for. Defaults to globalThis. */
    view?: any
    /**
     * Suppress the browser default for game keys. On by default; a game that
     * wants the page to scroll normally can turn it off.
     */
    preventDefault?: boolean
}

/** Each DOM button index's bit in a pointer event's `buttons`: left, middle, right, back, forward. */
const BUTTON_BITS: readonly number[] = [1, 4, 2, 8, 16]

/** What a browser may go back or forward on. */
const SIDE_BUTTON_EVENTS = ["mousedown", "mouseup", "auxclick"] as const

/** Said once: the browser's refusal carries no reason a cart can read. */
let lockRefusalSaid = false
const LOCK_REFUSED = "[oj] The browser refused to lock the pointer. It grants a lock only in a press (a click or a key), and not again straight after Escape let it go."

/** True when this build has a DOM to listen to at all. */
export function hasDom(view: any = globalThis): boolean {
    return typeof view?.addEventListener === "function" && typeof view?.document !== "undefined"
}

/**
 * Pushes browser events into a sink. Returns a function that detaches every
 * listener; call it on unload, or the next game inherits these.
 */
export function createDomInputAdapter(sink: InputSink, options: DomInputOptions = {}): () => void {
    const view = options.view ?? globalThis
    if (!hasDom(view)) {
        // Not an error: a native build has no DOM, and the caller decides
        // whether that is a problem. Returning a no-op keeps teardown uniform.
        return () => {}
    }
    const target = options.target ?? null
    const preventDefault = options.preventDefault !== false

    // The element a lock holds the pointer to: the canvas, or the page.
    const doc = view.document
    const lockElement = target ?? doc?.documentElement ?? null
    const isLocked = () => lockElement !== null && doc?.pointerLockElement === lockElement
    const lockHost: PointerLockHost | null =
        typeof lockElement?.requestPointerLock === "function" && typeof doc?.exitPointerLock === "function"
            ? {
                request: () => {
                    // A phone has the method and nothing to lock: asking would only be refused.
                    if (view.matchMedia?.("(any-pointer: fine)")?.matches === false) return
                    try {
                        // Chrome answers with a promise as well as the event; the event is what is read.
                        lockElement.requestPointerLock()?.catch?.(() => {})
                    } catch {
                        onLockError()
                    }
                },
                exit: () => doc.exitPointerLock(),
            }
            : null

    /** CSS pixels relative to the target's top-left corner. */
    const at = (event: any): [number, number] => {
        if (target !== null && typeof target.getBoundingClientRect === "function") {
            const rect = target.getBoundingClientRect()
            return [event.clientX - rect.left, event.clientY - rect.top]
        }
        return [event.clientX, event.clientY]
    }

    /*
     * The frames share.ts may ask the browser in: those of the events that
     * grant a page user activation, as HTML defines them (a keydown other than
     * Escape, a mouse button going down, a touch or pen lifting), and of a
     * mouse button coming up. A finger going down grants nothing on a phone,
     * so a share asked for in the frame a touch began would be refused there.
     *
     * The mouse's release grants nothing either, but the press it ends just
     * did, and a Button's onClick fires on the release: a click held across
     * frames (any real one, at 60 fps) had its onClick refused when only the
     * press counted. Found 6 Nov by the share fixture on Windows CI, where
     * frames were short enough to split its 70 ms click.
     */
    const onKeyDown = (event: any) => {
        if (preventDefault && (PREVENT_DEFAULT_CODES.has(event.code) || claimedAt(event) === "keydown")) event.preventDefault()
        sink.keyDown(event.code)
        if (event.key !== "Escape") sink.activate()
    }
    const onKeyUp = (event: any) => { sink.keyUp(event.code) }
    const onKeyPress = (event: any) => {
        if (preventDefault && (PREVENT_DEFAULT_PRESS_CODES.has(event.code) || claimedAt(event) === "keypress")) event.preventDefault()
    }
    // A touch drives both paths. UI Toolkit needs the pointer so a tap can press
    // a button, and a game needs the touch so it can tell two fingers apart.
    // Unity does the same: a touch moves the mouse and appears in Input.touches.
    const isTouch = (event: any) => event.pointerType === "touch"

    // Where Unity last saw the mouse, in client pixels; null before any move and after a touch.
    let unityMouse: [number, number] | null = null
    const canTellUnity = typeof target?.dispatchEvent === "function" && typeof view.MouseEvent === "function"
    const placeUnityMouse = (event: any) => {
        if (unityMouse !== null && unityMouse[0] === event.clientX && unityMouse[1] === event.clientY) return
        unityMouse = [event.clientX, event.clientY]
        if (!canTellUnity || isLocked()) return
        // The button going down is not held yet: a move before a press never says it is.
        const pressing = BUTTON_BITS[event.button] ?? 0
        target.dispatchEvent(new view.MouseEvent("mousemove", {
            clientX: event.clientX, clientY: event.clientY, screenX: event.screenX, screenY: event.screenY,
            buttons: (typeof event.buttons === "number" ? event.buttons : 0) & ~pressing, bubbles: true, cancelable: true, view,
        }))
    }

    // A second mouse button pressed while one is held, or one of two let go, arrives
    // as a pointermove naming that button, not as a pointerdown or pointerup: the
    // Pointer Events spec fires those only for the first press and the last release.
    // Read from `buttons`, so "both buttons walk forward" sees the second one.
    const onPointerMove = (event: any) => {
        const [x, y] = at(event)
        if (!isTouch(event)) unityMouse = [event.clientX, event.clientY]
        if (isLocked()) sink.pointerMoveBy(event.movementX ?? 0, event.movementY ?? 0)
        else sink.pointerMove(x, y)
        if (isTouch(event)) sink.touchMove(event.pointerId, x, y)
        else if (event.button >= 0 && typeof event.buttons === "number" && BUTTON_BITS[event.button] !== undefined) {
            if ((event.buttons & BUTTON_BITS[event.button]) !== 0) sink.pointerDown(event.button, x, y)
            else sink.pointerUp(event.button, x, y)
        }
    }
    const onPointerDown = (event: any) => {
        const [x, y] = at(event)
        if (!isTouch(event)) placeUnityMouse(event)
        else unityMouse = null
        sink.pointerDown(event.button, x, y)
        // A tap's pointerdown says "touch"; the browser's compatibility mouse
        // events that follow it are not listened to, so it never reads as a click.
        sink.pointerType(event.pointerType)
        if (isTouch(event)) sink.touchDown(event.pointerId, x, y)
        if (event.pointerType === "mouse") sink.activate()
    }
    const onPointerUp = (event: any) => {
        const [x, y] = at(event)
        sink.pointerUp(event.button, x, y)
        if (isTouch(event)) sink.touchUp(event.pointerId, x, y, event.type === "pointercancel")
        if (event.type === "pointerup") sink.activate()
    }
    // Right-drag is a camera's turn, so the browser's own menu never opens over a game.
    // A cart that wants a menu of its own reads the right button as any other.
    const onContextMenu = (event: any) => { if (preventDefault) event.preventDefault() }
    // The mouse's side buttons are a game's to use. Left alone, the browser goes back
    // a page on the release, and the game with it.
    const onSideButton = (event: any) => { if (preventDefault && (event.button === 3 || event.button === 4)) event.preventDefault() }
    const onWheel = (event: any) => {
        if (preventDefault) event.preventDefault()
        sink.wheel(event.deltaX, event.deltaY)
    }
    const onBlur = () => { sink.blur() }
    const onLockChange = () => { sink.pointerLocked(isLocked()) }
    const onLockError = () => {
        if (lockRefusalSaid) return
        lockRefusalSaid = true
        console.warn(LOCK_REFUSED)
    }
    const onVisibility = () => {
        const hidden = view.document?.hidden === true
        if (hidden) sink.blur()
        setPageHidden(hidden)
    }

    // Wheel must be non-passive or preventDefault is ignored and logged as a
    // console violation; the others are passive-friendly but registered the
    // same way so the removal calls stay symmetrical.
    const wheelOptions = { passive: !preventDefault }

    // Keys are captured on the way down. Unity registers its own keyboard
    // listeners on the same document, and anything that calls stopPropagation
    // there would otherwise silently cut the game off from the keyboard. The
    // capture flag is part of the listener's identity, so removal repeats it.
    const capture = true

    view.addEventListener("keydown", onKeyDown, capture)
    view.addEventListener("keyup", onKeyUp, capture)
    view.addEventListener("keypress", onKeyPress, capture)
    view.addEventListener("pointermove", onPointerMove)
    view.addEventListener("pointerdown", onPointerDown)
    // Up on the window, not the target: a drag that ends outside the canvas
    // still has to release the button, or it reads as held forever.
    view.addEventListener("pointerup", onPointerUp)
    view.addEventListener("pointercancel", onPointerUp)
    view.addEventListener("wheel", onWheel, wheelOptions)
    view.addEventListener("contextmenu", onContextMenu)
    // Captured, and before keepPressOrder: a release it holds back never gets further.
    for (const type of SIDE_BUTTON_EVENTS) view.addEventListener(type, onSideButton, capture)
    view.addEventListener("blur", onBlur)
    view.document?.addEventListener?.("visibilitychange", onVisibility)
    if (view.document?.hidden === true) setPageHidden(true)
    if (lockHost !== null) {
        doc.addEventListener("pointerlockchange", onLockChange)
        doc.addEventListener("pointerlockerror", onLockError)
    }
    sink.setPointerLock(lockHost)
    // A release held for Unity's frame fires a Button's onClick that much later
    // than its pointerup, so its frame may ask the browser too.
    const letGo = target === null ? () => {} : keepPressOrder(view, { locked: isLocked, released: () => sink.activate() })
    // The page's primary pointer, read each time until a press says, since a
    // tablet's mode can change it. A touchscreen laptop guesses the mouse.
    sink.setPointerGuess(typeof view.matchMedia === "function"
        ? () => view.matchMedia("(pointer: coarse)")?.matches === true ? "touch" : "mouse"
        : null)

    const nav = view.navigator
    sink.setGamepads(typeof nav?.getGamepads === "function" ? () => nav.getGamepads() : null)

    // The share sheet and the clipboard, called by share.ts in the frame of a press.
    setShareBrowser({
        share: typeof nav?.share === "function" ? (data: ShareData) => nav.share(data) : null,
        canShare: typeof nav?.canShare === "function" ? (data: ShareData) => nav.canShare(data) : null,
        copy: typeof nav?.clipboard?.writeText === "function" ? (text: string) => nav.clipboard.writeText(text) : null,
    })

    return () => {
        letGo()
        view.removeEventListener("keydown", onKeyDown, capture)
        view.removeEventListener("keyup", onKeyUp, capture)
        view.removeEventListener("keypress", onKeyPress, capture)
        view.removeEventListener("pointermove", onPointerMove)
        view.removeEventListener("pointerdown", onPointerDown)
        view.removeEventListener("pointerup", onPointerUp)
        view.removeEventListener("pointercancel", onPointerUp)
        view.removeEventListener("wheel", onWheel, wheelOptions)
        view.removeEventListener("contextmenu", onContextMenu)
        for (const type of SIDE_BUTTON_EVENTS) view.removeEventListener(type, onSideButton, capture)
        view.removeEventListener("blur", onBlur)
        view.document?.removeEventListener?.("visibilitychange", onVisibility)
        if (lockHost !== null) {
            doc.removeEventListener("pointerlockchange", onLockChange)
            doc.removeEventListener("pointerlockerror", onLockError)
            // The next game starts with the pointer free.
            if (isLocked()) doc.exitPointerLock()
        }
        sink.setPointerLock(null)
        sink.setPointerGuess(null)
        sink.setGamepads(null)
        setShareBrowser(null)
    }
}
