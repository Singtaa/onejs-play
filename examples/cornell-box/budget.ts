// How much work a frame can afford, found by watching the frame time.
//
// A path tracer's cost is pixels times paths. More paths a frame only make
// the picture settle sooner, so that is the number that moves: up while frames
// keep up, down when they do not, without disturbing the picture. A path count
// that once fell behind becomes the ceiling, until frames have kept up for a
// while and it tries one higher again. Pixels drop only when a single path a
// frame is still too slow, since a new pixel count starts the picture again.

/** Pixels a layout point, as ShaderProgram's pixelRatio takes it, best first. */
export const SCALES = [1, 0.75, 0.55, 0.4]
export const MAX_PATHS = 8

/** Seconds of frames averaged before each decision. */
const WINDOW = 0.3
const SLOW = 1 / 45
const FAST = 1 / 57
/** Seconds of steady frames at the ceiling before trying above it again. */
const RETRY = 6

export interface Budget {
    /** Index into SCALES. */
    scale: number
    paths: number
    ceiling: number
    steady: number
    sum: number
    frames: number
    warmup: number
}

export function createBudget(warmup = 0.3): Budget {
    return { scale: 0, paths: 1, ceiling: MAX_PATHS, steady: 0, sum: 0, frames: 0, warmup }
}

/** Feeds one frame; answers true when the budget changed. */
export function stepBudget(b: Budget, dt: number): boolean {
    if (b.warmup > 0) {
        b.warmup -= dt
        return false
    }
    b.sum += dt
    b.frames++
    if (b.sum < WINDOW) return false
    const mean = b.sum / b.frames
    b.sum = 0
    b.frames = 0
    if (mean > SLOW) {
        b.steady = 0
        if (b.paths > 1) {
            b.paths--
            b.ceiling = b.paths
            return true
        }
        if (b.scale < SCALES.length - 1) {
            b.scale++
            // A new pixel count takes a moment to settle before it is judged.
            b.warmup = 0.3
            return true
        }
        return false
    }
    if (mean < FAST) {
        b.steady += WINDOW
        if (b.steady >= RETRY && b.ceiling < MAX_PATHS) {
            b.ceiling++
            b.steady = 0
        }
        if (b.paths < b.ceiling) {
            b.paths++
            return true
        }
    }
    return false
}
