// How many pixels a heavy shader can afford, found by watching the frame time.
//
// A fragment shader's cost is its pixel count, and the same cart runs on a
// desktop GPU and on a phone with a tenth of it. So the picture starts at one
// pixel per layout point, sharpens toward the screen's own density while frames
// keep up, and backs off when they do not. A level that once fell behind becomes
// the ceiling, so it settles instead of see-sawing between two, until frames
// have kept up for a while and it tries a little higher again.

export const MIN_SCALE = 0.35

/** Seconds of frames averaged before each decision. */
const WINDOW = 0.6
/** Frames this slow or slower step the scale down. */
const SLOW = 1 / 48
/** Frames this fast leave room to step it up. */
const FAST = 1 / 57
/** Seconds of steady frames before the ceiling lifts a step. */
const RETRY = 8

export interface Governor {
    scale: number
    ceiling: number
    steady: number
    sum: number
    frames: number
    warmup: number
}

export function createGovernor(start = 1, warmup = 1): Governor {
    return { scale: start, ceiling: Infinity, steady: 0, sum: 0, frames: 0, warmup }
}

/** Feeds one frame; answers the new scale when it should change, or null. */
export function stepGovernor(g: Governor, dt: number, max: number): number | null {
    if (g.warmup > 0) {
        g.warmup -= dt
        return null
    }
    g.sum += dt
    g.frames++
    if (g.sum < WINDOW) return null
    const mean = g.sum / g.frames
    g.sum = 0
    g.frames = 0
    let next = g.scale
    if (mean > SLOW && g.scale > MIN_SCALE) {
        g.ceiling = g.scale * 0.95
        g.steady = 0
        next = Math.max(MIN_SCALE, g.scale * 0.8)
    } else if (mean < FAST) {
        g.steady += WINDOW
        if (g.steady >= RETRY && g.ceiling < max) {
            g.ceiling *= 1.15
            g.steady = 0
        }
        const top = Math.min(max, g.ceiling)
        if (g.scale < top) next = Math.min(top, g.scale * 1.15)
    }
    if (Math.abs(next - g.scale) < 0.02) return null
    g.scale = next
    return next
}

/** Frames a second over the last stretch, smoothed for a readout. */
export function smoothFps(previous: number, dt: number): number {
    if (dt <= 0) return previous
    const now = 1 / dt
    return previous === 0 ? now : previous + (now - previous) * 0.05
}
