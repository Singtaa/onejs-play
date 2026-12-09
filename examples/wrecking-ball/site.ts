// The demolition site around the wall: packed dirt with patches through it,
// and rubble left lying from walls before this one. All of it from numbers,
// seeded, so every visit is the same site.

/** A value from 0 to 1 for a lattice point, the same every time. */
function hash(x: number, z: number, seed: number): number {
    let h = (x * 374761393 + z * 668265263 + seed * 2147483647) | 0
    h = Math.imul(h ^ (h >>> 13), 1274126177)
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/** Smooth noise from 0 to 1: the lattice values blended with a smoothstep. */
function noise(x: number, z: number, seed: number): number {
    const ix = Math.floor(x), iz = Math.floor(z)
    const fx = x - ix, fz = z - iz
    const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz)
    const a = hash(ix, iz, seed), b = hash(ix + 1, iz, seed)
    const c = hash(ix, iz + 1, seed), d = hash(ix + 1, iz + 1, seed)
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v
}

/** Three octaves of `noise`, from 0 to 1. */
export function fbm(x: number, z: number, seed: number): number {
    return (noise(x, z, seed) * 4 + noise(x * 2.1, z * 2.1, seed + 1) * 2 + noise(x * 4.3, z * 4.3, seed + 2)) / 7
}

/**
 * A flat square of ground `size` metres across with its top at y = 0,
 * `cells` along a side, coloured a vertex at a time: `base` dirt darkened in
 * patches and lightened where it has dried.
 */
export function ground(size: number, cells: number, base: readonly [number, number, number]) {
    const positions: number[] = []
    const colors: number[] = []
    const indices: number[] = []
    const step = size / cells
    for (let i = 0; i <= cells; i++) {
        for (let j = 0; j <= cells; j++) {
            const x = -size / 2 + j * step, z = -size / 2 + i * step
            positions.push(x, 0, z)
            const patch = fbm(x * 0.18, z * 0.18, 7)
            const grain = fbm(x * 1.3, z * 1.3, 11)
            const shade = 0.72 + patch * 0.42 + (grain - 0.5) * 0.16
            colors.push(base[0] * shade, base[1] * shade, base[2] * shade)
        }
    }
    for (let i = 0; i < cells; i++) {
        for (let j = 0; j < cells; j++) {
            const a = i * (cells + 1) + j, b = a + cells + 1
            // Clockwise seen from above, as Unity draws a front face.
            indices.push(a, b, a + 1, a + 1, b, b + 1)
        }
    }
    return { positions, colors, indices }
}

/**
 * Flat ground from `inner` metres out to the horizon, its colour fading from
 * `near` to `far` with distance: the haze a fog would give, without fogging
 * the sky too. Just under y = 0, so the detailed ground covers its middle.
 */
export function distance(inner: number, near: readonly [number, number, number], far: readonly [number, number, number]) {
    const radii = [inner, inner * 1.6, inner * 2.6, inner * 4.5, inner * 8, inner * 16, inner * 40]
    const segments = 64
    const positions: number[] = []
    const colors: number[] = []
    const indices: number[] = []
    radii.forEach((r, k) => {
        const t = Math.min(1, Math.sqrt((r - inner) / (inner * 10)))
        for (let j = 0; j < segments; j++) {
            const a = (j / segments) * Math.PI * 2
            positions.push(Math.cos(a) * r, -0.02, Math.sin(a) * r)
            colors.push(near[0] + (far[0] - near[0]) * t, near[1] + (far[1] - near[1]) * t, near[2] + (far[2] - near[2]) * t)
            if (k === 0) continue
            const a0 = (k - 1) * segments + j, a1 = (k - 1) * segments + (j + 1) % segments
            const b0 = a0 + segments, b1 = a1 + segments
            indices.push(a0, a1, b0, a1, b1, b0)
        }
    })
    return { positions, colors, indices }
}

/** Broken pieces scattered in a ring round the wall, clear of where its own bricks land. */
export function rubble(count: number, inner: number, outer: number, seed: number) {
    const out: { x: number, y: number, z: number, yaw: number, pitch: number, roll: number, scale: number }[] = []
    for (let i = 0; i < count; i++) {
        const a = hash(i, 1, seed) * Math.PI * 2
        const r = inner + (outer - inner) * Math.sqrt(hash(i, 2, seed))
        const scale = 0.5 + hash(i, 3, seed) * 0.9
        out.push({
            x: Math.cos(a) * r, y: 0.06 * scale, z: Math.sin(a) * r,
            yaw: hash(i, 4, seed) * 360, pitch: (hash(i, 5, seed) - 0.5) * 30, roll: (hash(i, 6, seed) - 0.5) * 30,
            scale,
        })
    }
    return out
}
