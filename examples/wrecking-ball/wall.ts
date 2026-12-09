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
 * degrees out behind the wall, swinging through it toward the camera. The
 * plane it swings in is turned `yaw` degrees from straight through the wall
 * (+z), so it comes in at a slant. Small-angle motion, theta = A cos(sqrt(g / L) t):
 * the period follows gravity, as it should.
 */
export function swing(pivot: Vec3, length: number, amplitude: number, gravity: number, seconds: number, yaw = 0): Vec3 {
    const theta = (amplitude * Math.PI / 180) * Math.cos(Math.sqrt(gravity / length) * seconds)
    const out = length * Math.sin(theta), turn = yaw * Math.PI / 180
    return [pivot[0] + out * Math.sin(turn), pivot[1] - length * Math.cos(theta), pivot[2] + out * Math.cos(turn)]
}

/** Seconds for the ball to come back where it was let go. */
export function period(length: number, gravity: number): number {
    return 2 * Math.PI * Math.sqrt(length / gravity)
}

/** Six numbers a body a frame: x, y, z, yaw, pitch, roll. */
export const POSE = 6

/** Every frame's poses, and the moment each was taken, kept to be played back in reverse. */
export class Recording {
    readonly frames: Float32Array[] = []
    readonly times: number[] = []
    constructor(readonly bodies: number) {}

    add(read: (i: number, out: Float32Array, at: number) => void, time: number): void {
        const f = new Float32Array(this.bodies * POSE)
        for (let i = 0; i < this.bodies; i++) read(i, f, i * POSE)
        this.frames.push(f)
        this.times.push(time)
    }

    /** The moment of the frame `at(back)` returns. */
    timeAt(back: number): number {
        return this.times[Math.max(0, this.times.length - 1 - Math.floor(back))] ?? 0
    }

    clear(): void {
        this.frames.length = 0
        this.times.length = 0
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
