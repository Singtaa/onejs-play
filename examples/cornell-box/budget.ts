// How much work a frame can afford, found by watching the frame time.
//
// A path tracer's cost is pixels times samples. Each rung of the ladder is one
// such pair, cheapest first; the cart climbs while frames keep up and steps
// down when they do not. A rung that once fell behind becomes the ceiling, so
// it settles instead of see-sawing, until frames have kept up for a while and
// it tries one rung higher again. Changing the pixel count clears the
// picture, so the ladder only moves between rungs with a pause between.

export interface Rung {
    /** Pixels a layout point, as ShaderProgram's pixelRatio takes it. */
    scale: number
    /** Paths a pixel each frame. */
    spp: number
}

export const LADDER: readonly Rung[] = [
    { scale: 0.4, spp: 1 },
    { scale: 0.55, spp: 1 },
    { scale: 0.75, spp: 1 },
    { scale: 1, spp: 1 },
    { scale: 1, spp: 2 },
    { scale: 1.5, spp: 2 },
    { scale: 2, spp: 2 },
    { scale: 2, spp: 4 },
]

/** Seconds of frames averaged before each decision. */
const WINDOW = 0.75
const SLOW = 1 / 45
const FAST = 1 / 57
/** Seconds of steady frames at the ceiling before trying above it again. */
const RETRY = 8

export interface Budget {
    rung: number
    ceiling: number
    steady: number
    sum: number
    frames: number
    warmup: number
}

/** Starts at the cheapest rung: a slow phone's first frame must not take seconds. */
export function createBudget(rung = 0, warmup = 0.3): Budget {
    return { rung, ceiling: LADDER.length - 1, steady: 0, sum: 0, frames: 0, warmup }
}

/** The highest rung whose scale the screen can show: no point drawing past its own pixels. */
export function topRung(pixelRatio: number): number {
    let top = 0
    LADDER.forEach((r, i) => { if (r.scale <= Math.max(1, pixelRatio)) top = i })
    return top
}

/** Feeds one frame; answers the new rung when it should change, or null. */
export function stepBudget(b: Budget, dt: number, top: number): number | null {
    if (b.warmup > 0) {
        b.warmup -= dt
        return null
    }
    b.sum += dt
    b.frames++
    if (b.sum < WINDOW) return null
    const mean = b.sum / b.frames
    b.sum = 0
    b.frames = 0
    let next = b.rung
    if (mean > SLOW && b.rung > 0) {
        b.ceiling = b.rung - 1
        b.steady = 0
        next = b.rung - 1
    } else if (mean < FAST) {
        b.steady += WINDOW
        if (b.steady >= RETRY && b.ceiling < LADDER.length - 1) {
            b.ceiling++
            b.steady = 0
        }
        if (b.rung < Math.min(top, b.ceiling)) next = b.rung + 1
    }
    if (next === b.rung) return null
    b.rung = next
    // Give the new rung a moment before judging it.
    b.warmup = 0.5
    return next
}
