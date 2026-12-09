// The soft dark a blob leaves on the floor under it: a contact shadow, the
// kind games have drawn under characters since there were games, as a blur
// that spreads and pales the higher the thing above stands (a "blob shadow";
// its soft spread is the penumbra of a light as wide as the sky).
//
// Each ball darkens the floor by a Gaussian under its centre, `spread` wider
// for every metre it stands above the floor and paler by the same share
// squared, so a ball's shadow holds the same amount of dark however high it
// is. Where shadows overlap they darken as layers do, never past black.

import type { Ball } from "./surface"

export interface Shadow {
    /** The floor patch's corners: a square `size` metres across, `cells` along each side. */
    positions: Float32Array
    normals: Float32Array
    /** r, g, b and a a vertex: black, as dark as the shadow is there. */
    colors: Float32Array
    indices: Uint32Array
}

export function createShadow(size: number, cells: number, floor: number): Shadow {
    const side = cells + 1, count = side * side
    const positions = new Float32Array(count * 3), normals = new Float32Array(count * 3), colors = new Float32Array(count * 4)
    for (let j = 0; j < side; j++) {
        for (let i = 0; i < side; i++) {
            const v = j * side + i
            positions.set([(i / cells - 0.5) * size, floor, (j / cells - 0.5) * size], v * 3)
            normals[v * 3 + 1] = 1
        }
    }
    const indices = new Uint32Array(cells * cells * 6)
    for (let j = 0, o = 0; j < cells; j++) {
        for (let i = 0; i < cells; i++, o += 6) {
            const a = j * side + i, b = a + 1, c = a + side, d = c + 1
            indices.set([a, c, b, b, c, d], o)
        }
    }
    return { positions, normals, colors, indices }
}

/** How dark the floor is at (x, z) under `balls`, 0 to 1, each ball `darkness` at most. */
export function shade(balls: readonly Ball[], x: number, z: number, floor: number, spread: number, darkness: number): number {
    let light = 1
    for (const b of balls) {
        const height = Math.max(0, b.y - b.r - floor)
        const width = b.r * (1 + spread * height)
        const dx = x - b.x, dz = z - b.z
        const pale = (b.r / width) * (b.r / width)
        light *= 1 - darkness * pale * Math.exp(-(dx * dx + dz * dz) / (width * width))
    }
    return 1 - light
}

/**
 * Writes each vertex's darkness under `balls` into the shadow's alphas.
 * Black is blended over the floor in linear light, where keeping a fifth of a
 * colour looks like keeping half, so the alpha is worked out from how dark the
 * floor should look: what it keeps, raised to 2.2.
 */
export function cast(shadow: Shadow, balls: readonly Ball[], floor: number, spread: number, darkness: number): void {
    const P = shadow.positions, C = shadow.colors
    for (let v = 0, n = P.length / 3; v < n; v++) {
        C[v * 4 + 3] = 1 - Math.pow(1 - shade(balls, P[v * 3], P[v * 3 + 2], floor, spread, darkness), 2.2)
    }
}
