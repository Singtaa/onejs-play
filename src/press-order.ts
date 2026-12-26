/**
 * Keeps a mouse press where it was made, for Unity's WebGL player.
 *
 * Unity reads the mouse once a frame: the place it was last seen, and the
 * buttons that went down since. So a press and a move before the next frame
 * press UI Toolkit where the move ended, on whatever is there. A quick flick
 * from one button to the next pressed the next one, and more often the slower
 * the frames (a 72 px move in the press's own frame, 6 of 6; Win 003, 23 Dec).
 *
 * So once a press has gone to Unity, the moves after it are held back until
 * Unity's frame has run, and so is every mouse event behind the first held
 * one, in order: a release must not overtake the move before it. A press with
 * no move after it holds nothing, so an ordinary click is not a frame later.
 *
 * Mouse events only, since those are all Unity's player listens to for a mouse
 * or a pen; a touch has its own path there and carries its own places.
 */

const TYPES = ["mousemove", "mousedown", "mouseup"] as const

/**
 * Page frames until Unity has surely run one. The container's own
 * requestAnimationFrame may tick before Unity's loop in the same page frame,
 * so the first tick after a press proves nothing and the second does.
 */
const FRAMES = 2

export interface PressOrderOptions {
    /** While true, nothing is held: a locked pointer has no place to be wrong about. */
    locked(): boolean
    /** A held release has just been handed to Unity. */
    released(): void
}

/** Starts holding on `view`, and returns the detach, which hands Unity whatever is still held. */
export function keepPressOrder(view: any, options: PressOrderOptions): () => void {
    if (typeof view.MouseEvent !== "function" || typeof view.requestAnimationFrame !== "function") return () => {}

    let pressedAt: [number, number] | null = null
    const held: any[] = []
    let replaying = false
    let detached = false

    const moves = (event: any) => event.type === "mousemove"
        && pressedAt !== null && (event.clientX !== pressedAt[0] || event.clientY !== pressedAt[1])

    const delivered = (event: any) => {
        if (event.type !== "mousedown") return
        if (pressedAt === null) wait(FRAMES)
        pressedAt = [event.clientX, event.clientY]
    }

    const wait = (frames: number) => {
        view.requestAnimationFrame(() => {
            if (detached) return
            if (frames > 1) wait(frames - 1)
            else replay()
        })
    }

    /** Hands Unity what was held, up to the first move after another press. */
    const replay = (all = false) => {
        pressedAt = null
        while (held.length > 0) {
            if (!all && moves(held[0])) return
            const event = held.shift()
            replaying = true
            try {
                event.target.dispatchEvent(new view.MouseEvent(event.type, {
                    clientX: event.clientX, clientY: event.clientY, screenX: event.screenX, screenY: event.screenY,
                    button: event.button, buttons: event.buttons, detail: event.detail,
                    ctrlKey: event.ctrlKey, shiftKey: event.shiftKey, altKey: event.altKey, metaKey: event.metaKey,
                    bubbles: true, cancelable: true, view,
                }))
            } finally {
                replaying = false
            }
            delivered(event)
            if (event.type === "mouseup") options.released()
        }
    }

    const onMouse = (event: any) => {
        if (replaying) return
        if (held.length === 0 && (options.locked() || !moves(event))) {
            delivered(event)
            return
        }
        event.stopImmediatePropagation()
        // Only the last of a run of moves is a place Unity would have seen.
        const last = held[held.length - 1]
        if (event.type === "mousemove" && last?.type === "mousemove" && last.buttons === event.buttons) held.pop()
        held.push(event)
    }

    // Captured on the window, so Unity's listeners on the canvas come after.
    for (const type of TYPES) view.addEventListener(type, onMouse, true)
    return () => {
        for (const type of TYPES) view.removeEventListener(type, onMouse, true)
        replay(true)
        detached = true
    }
}
