// Dust and chips where the ball strikes and where bricks land. Every particle
// is a closed form in its age, so the picture at any moment comes from the
// moment alone: the rewind shows the dust settling back into the hit simply
// by asking for earlier moments. Each one is drawn as a disc facing the
// camera, opaque in the middle and clear at its rim, so no texture is needed.
// They are drawn unlit, so the colours here are the lit colours of sunny dust
// and brick.

export type Vec3 = [number, number, number]

export interface Puff {
    /** When it was thrown, on the cycle's clock. */
    born: number
    at: Vec3
    velocity: Vec3
    /** Metres across when grown. */
    size: number
    /** Seconds it lasts. */
    life: number
    chip: boolean
}

/** Rim points a disc. */
export const SIDES = 8
const PER = SIDES + 1
const DRAG = 2.2            // how quickly dust loses the speed it was thrown with, per second
const RISE = 0.35           // metres a second dust drifts up as it spreads
const GRAVITY = 9.81
const DUST: Vec3 = [0.86, 0.72, 0.56]
const CHIP: Vec3 = [0.72, 0.36, 0.24]

/** A value from 0 to 1, the same for the same two numbers. */
function hash(a: number, b: number): number {
    let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263)
    h = Math.imul(h ^ (h >>> 13), 1274126177)
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/**
 * Throws `dust` puffs and `chips` chips from `at` at time `born`, as hard as
 * `speed` says, mostly back out of the hit along `toward`. `seed` keeps it
 * the same every cycle. Nothing past `max` is kept.
 */
export function emit(out: Puff[], max: number, at: Readonly<Vec3>, toward: Readonly<Vec3>, speed: number, born: number, dust: number, chips: number, seed: number) {
    const push = Math.min(1.5, speed / 6)
    for (let i = 0; i < dust + chips && out.length < max; i++) {
        const chip = i >= dust
        const r = (k: number) => hash(seed * 31 + i, k) * 2 - 1
        const s = chip ? 2.5 + push * 3 : 0.8 + push * 1.6
        out.push({
            born,
            at: [at[0] + r(1) * 0.15, at[1] + r(2) * 0.15, at[2] + r(3) * 0.15],
            velocity: [
                (toward[0] * 0.7 + r(4) * 0.6) * s,
                (chip ? 0.6 + hash(seed * 31 + i, 5) : r(5) * 0.3 + 0.2) * s,
                (toward[2] * 0.7 + r(6) * 0.6) * s,
            ],
            size: chip ? 0.025 + hash(seed, i) * 0.03 : 0.5 + hash(seed, i) * 0.7,
            life: chip ? 2.5 : 1.4 + hash(seed + 1, i) * 1.2,
            chip,
        })
    }
}

/** Where a puff is at `now`, how wide and how opaque; null before it is thrown or after it is gone. */
export function state(p: Puff, now: number): { at: Vec3, radius: number, alpha: number } | null {
    const age = now - p.born
    if (age < 0 || age > p.life) return null
    const left = 1 - age / p.life
    if (p.chip) {
        // Thrown, falling, and lying where it lands.
        const vy = p.velocity[1], drop = Math.max(0, p.at[1] - 0.03)
        const lands = (vy + Math.sqrt(vy * vy + 2 * GRAVITY * drop)) / GRAVITY
        const flying = Math.min(age, lands)
        const y = Math.max(0.03, p.at[1] + p.velocity[1] * flying - 0.5 * GRAVITY * flying * flying)
        return {
            at: [p.at[0] + p.velocity[0] * flying, y, p.at[2] + p.velocity[2] * flying],
            radius: p.size,
            alpha: Math.min(1, left * 4),
        }
    }
    // Slowed by the air, rising and spreading as it thins.
    const travel = (1 - Math.exp(-DRAG * age)) / DRAG
    const radius = p.size * (0.35 + 0.65 * (1 - Math.exp(-2.5 * age)))
    return {
        // Kept most of its width off the ground, which would cut the disc straight across.
        at: [p.at[0] + p.velocity[0] * travel, Math.max(radius * 0.8, p.at[1] + p.velocity[1] * travel + RISE * age), p.at[2] + p.velocity[2] * travel],
        radius,
        alpha: 0.5 * Math.pow(left, 1.6) * Math.min(1, age * 10),
    }
}

/** Buffers for `max` discs, and the triangles that never change. */
export function createDiscs(max: number) {
    const indices: number[] = []
    for (let d = 0; d < max; d++) {
        const c = d * PER
        for (let k = 0; k < SIDES; k++) indices.push(c, c + 1 + k, c + 1 + (k + 1) % SIDES)
    }
    return { positions: new Float32Array(max * PER * 3), colors: new Float32Array(max * PER * 4), indices, max }
}

/**
 * Writes every puff alive at `now` into the discs, flat to a camera whose
 * screen right and up are `right` and `up`. Slots left over collapse to
 * nothing. Returns how many are showing.
 */
export function fill(discs: ReturnType<typeof createDiscs>, puffs: readonly Puff[], now: number, right: Readonly<Vec3>, up: Readonly<Vec3>): number {
    const P = discs.positions, C = discs.colors
    let d = 0
    for (const p of puffs) {
        if (d >= discs.max) break
        const s = state(p, now)
        if (!s) continue
        const tone = p.chip ? CHIP : DUST
        for (let k = 0; k < PER; k++) {
            const v = d * PER + k
            let x = s.at[0], y = s.at[1], z = s.at[2]
            if (k > 0) {
                const a = ((k - 1) / SIDES) * Math.PI * 2
                const cx = Math.cos(a) * s.radius, cy = Math.sin(a) * s.radius
                x += right[0] * cx + up[0] * cy; y += right[1] * cx + up[1] * cy; z += right[2] * cx + up[2] * cy
            }
            P[v * 3] = x; P[v * 3 + 1] = y; P[v * 3 + 2] = z
            C[v * 4] = tone[0]; C[v * 4 + 1] = tone[1]; C[v * 4 + 2] = tone[2]
            // A chip is solid to its edge; dust fades to nothing at its rim.
            C[v * 4 + 3] = k === 0 || p.chip ? s.alpha : 0
        }
        d++
    }
    for (let v = d * PER; v < discs.max * PER; v++) {
        P[v * 3] = 0; P[v * 3 + 1] = -10; P[v * 3 + 2] = 0
        C[v * 4 + 3] = 0
    }
    return d
}

/** Screen right and up for a camera at `eye` looking at `target`. */
export function facing(eye: Readonly<Vec3>, target: Readonly<Vec3>): { right: Vec3, up: Vec3 } {
    let fx = target[0] - eye[0], fy = target[1] - eye[1], fz = target[2] - eye[2]
    const fl = Math.hypot(fx, fy, fz) || 1
    fx /= fl; fy /= fl; fz /= fl
    // Unity's right is up x forward; its up is forward x right.
    let rx = fz, rz = -fx
    const rl = Math.hypot(rx, rz) || 1
    rx /= rl; rz /= rl
    return { right: [rx, 0, rz], up: [fy * rz, fz * rx - fx * rz, -fy * rx] }
}
