// Where the bricks go, how the ball swings, and the recording that runs it all
// backwards. Nothing here knows about the scene or the physics world.

export type Vec3 = [number, number, number]

export interface Brick {
    at: Vec3
    /** Width along the wall; height and depth are the brick's own. */
    width: number
}

/**
 * A wall in running bond: each row shifted half a brick from the one below,
 * with half bricks closing the ends of every other row, so no joint runs
 * straight up. Centred on x = 0, standing on y = 0, its face toward -z.
 */
export function layWall(columns: number, rows: number, length: number, height: number): Brick[] {
    const bricks: Brick[] = []
    const half = (columns * length) / 2
    for (let r = 0; r < rows; r++) {
        const y = height * (r + 0.5)
        const shifted = r % 2 === 1
        let x = -half
        const widths = shifted ? [length / 2, ...Array(columns - 1).fill(length), length / 2] : Array(columns).fill(length)
        for (const w of widths) {
            bricks.push({ at: [x + w / 2, y, 0], width: w })
            x += w
        }
    }
    return bricks
}

/**
 * The ball's place on a pendulum `seconds` after it is let go from `amplitude`
 * degrees out behind the wall (+z), swinging toward the camera. Small-angle
 * motion, theta = A cos(sqrt(g / L) t): the period follows gravity, as it should.
 */
export function swing(pivot: Vec3, length: number, amplitude: number, gravity: number, seconds: number): Vec3 {
    const theta = (amplitude * Math.PI / 180) * Math.cos(Math.sqrt(gravity / length) * seconds)
    return [pivot[0], pivot[1] - length * Math.cos(theta), pivot[2] + length * Math.sin(theta)]
}

/** Seconds for the ball to come back where it was let go. */
export function period(length: number, gravity: number): number {
    return 2 * Math.PI * Math.sqrt(length / gravity)
}

/** Six numbers a body a frame: x, y, z, yaw, pitch, roll. */
export const POSE = 6

/** Every frame's poses, kept to be played back in reverse. */
export class Recording {
    readonly frames: Float32Array[] = []
    constructor(readonly bodies: number) {}

    add(read: (i: number, out: Float32Array, at: number) => void): void {
        const f = new Float32Array(this.bodies * POSE)
        for (let i = 0; i < this.bodies; i++) read(i, f, i * POSE)
        this.frames.push(f)
    }

    /** The frame `back` frames before the last, held at the first. */
    at(back: number): Float32Array | null {
        if (this.frames.length === 0) return null
        return this.frames[Math.max(0, this.frames.length - 1 - Math.floor(back))]!
    }

    get length(): number {
        return this.frames.length
    }
}
