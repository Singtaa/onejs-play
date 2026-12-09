// A finger on the ink: where it is in the program's units, and how fast it moves.

export type Pair = [number, number]

/** The largest shove, in units (the shorter side) a second: a flick across the screen. */
export const FASTEST = 3

/**
 * A point on the stage in the program's units: 0 in the middle, y up, and one
 * unit the stage's shorter side, so the shorter side runs from -0.5 to 0.5.
 */
export function centred(x: number, y: number, width: number, height: number): Pair {
    const unit = Math.min(width, height) || 1
    return [(x - width / 2) / unit, (height / 2 - y) / unit]
}

/**
 * How fast a finger went from `from` (seen at `then`) to `to` (seen at `now`),
 * no faster than FASTEST either way. Two reads in one frame count a frame apart,
 * so a burst of moves is not read as a jump.
 */
export function velocity(from: Pair, then: number, to: Pair, now: number): Pair {
    const s = 1 / Math.max(now - then, 1 / 60)
    const clamp = (v: number) => Math.max(-FASTEST, Math.min(FASTEST, v))
    return [clamp((to[0] - from[0]) * s), clamp((to[1] - from[1]) * s)]
}
