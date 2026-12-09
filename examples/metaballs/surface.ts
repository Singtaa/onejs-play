// Metaballs, meshed by marching cubes.
//
// Each ball adds r^2 / d^2 to a field (Jim Blinn's blobby molecules, 1982, in
// the inverse-square form most demos use), and the surface is where the field
// crosses `iso`. Marching cubes (Lorensen and Cline, 1987) samples the field on
// a grid, and for every cube between eight samples looks up which of its edges
// the surface crosses (table.ts), places a corner on each by interpolating the
// two samples, and joins them into triangles.
//
// Normals are the field's gradient, worked out exactly from the balls, so the
// surface shades smoothly at any grid size; with `facets` each triangle gets
// its own flat normal instead, which shows the cubes it came from.
import { TRIANGLES, EDGE_CORNERS, CORNERS } from "./table"

export interface Ball {
    x: number
    y: number
    z: number
    r: number
    /** sRGB, 0 to 1. */
    color: readonly [number, number, number]
}

export interface Surface {
    positions: Float32Array
    normals: Float32Array
    colors: Float32Array
    indices: Uint32Array
    /** Vertices written by the last polygonize. */
    vertices: number
    /** The field at each grid point, reused frame to frame. */
    field: Float32Array
}

/** The most triangles a surface keeps room for: more are dropped, not drawn. */
export const MAX_TRIANGLES = 90_000

const EDGES = TRIANGLES.map((row) => Array.from(row, (c) => parseInt(c, 16)))

export function createSurface(): Surface {
    const vertices = MAX_TRIANGLES * 3
    const indices = new Uint32Array(vertices)
    for (let i = 0; i < vertices; i++) indices[i] = i
    return {
        positions: new Float32Array(vertices * 3),
        normals: new Float32Array(vertices * 3),
        colors: new Float32Array(vertices * 3),
        indices,
        vertices: 0,
        field: new Float32Array(0),
    }
}

/** The field at a point. */
export function fieldAt(balls: readonly Ball[], x: number, y: number, z: number): number {
    let f = 0
    for (let i = 0; i < balls.length; i++) {
        const b = balls[i]
        const dx = x - b.x, dy = y - b.y, dz = z - b.z
        f += (b.r * b.r) / (dx * dx + dy * dy + dz * dz + 1e-6)
    }
    return f
}

/**
 * Meshes the surface where the field crosses `iso`, over a cube `size` wide
 * centred on the origin, cut into `cells` cubes a side. Writes into `out` and
 * answers the number of triangles.
 */
export function polygonize(out: Surface, balls: readonly Ball[], cells: number, size: number, iso: number, facets: boolean): number {
    const side = cells + 1
    const count = side * side * side
    if (out.field.length < count) out.field = new Float32Array(count)
    const field = out.field
    const step = size / cells
    const origin = -size / 2

    // The field at every grid point, x fastest.
    for (let k = 0, at = 0; k < side; k++) {
        const z = origin + k * step
        for (let j = 0; j < side; j++) {
            const y = origin + j * step
            for (let i = 0; i < side; i++, at++) {
                field[at] = fieldAt(balls, origin + i * step, y, z)
            }
        }
    }

    const P = out.positions, N = out.normals, C = out.colors
    const ex = new Float32Array(36)
    const corner = new Float32Array(8)
    const offset = [0, 1, 1 + side, side, side * side, 1 + side * side, 1 + side + side * side, side + side * side]
    let v = 0
    let triangles = 0

    for (let k = 0; k < cells; k++) {
        for (let j = 0; j < cells; j++) {
            for (let i = 0; i < cells; i++) {
                const base = i + j * side + k * side * side
                let index = 0
                for (let c = 0; c < 8; c++) {
                    const f = field[base + offset[c]]
                    corner[c] = f
                    if (f < iso) index |= 1 << c
                }
                const edges = EDGES[index]
                if (edges.length === 0) continue
                if (triangles + edges.length / 3 > MAX_TRIANGLES) {
                    out.vertices = v
                    return triangles
                }

                // Where the surface crosses each edge this cube uses.
                for (let e = 0; e < 12; e++) {
                    const [a, b] = EDGE_CORNERS[e]
                    const fa = corner[a], fb = corner[b]
                    if ((fa < iso) === (fb < iso)) continue
                    const t = (iso - fa) / (fb - fa)
                    const ca = CORNERS[a], cb = CORNERS[b]
                    ex[e * 3] = origin + (i + ca[0] + (cb[0] - ca[0]) * t) * step
                    ex[e * 3 + 1] = origin + (j + ca[1] + (cb[1] - ca[1]) * t) * step
                    ex[e * 3 + 2] = origin + (k + ca[2] + (cb[2] - ca[2]) * t) * step
                }

                for (let n = 0; n < edges.length; n += 3) {
                    // With a corner counted in when its field is below iso, the
                    // table's order is clockwise seen from outside: the side
                    // Unity draws (surface.test.ts holds it to that).
                    const a = edges[n] * 3, b = edges[n + 1] * 3, c = edges[n + 2] * 3
                    P[v * 3] = ex[a]; P[v * 3 + 1] = ex[a + 1]; P[v * 3 + 2] = ex[a + 2]
                    P[v * 3 + 3] = ex[b]; P[v * 3 + 4] = ex[b + 1]; P[v * 3 + 5] = ex[b + 2]
                    P[v * 3 + 6] = ex[c]; P[v * 3 + 7] = ex[c + 1]; P[v * 3 + 8] = ex[c + 2]
                    if (facets) flatNormal(P, N, v)
                    for (let m = 0; m < 3; m++) shade(balls, P, N, C, v + m, !facets)
                    v += 3
                    triangles++
                }
            }
        }
    }
    out.vertices = v
    return triangles
}

/** One normal for the triangle's three corners: its face. */
function flatNormal(P: Float32Array, N: Float32Array, v: number): void {
    const o = v * 3
    const ux = P[o + 3] - P[o], uy = P[o + 4] - P[o + 1], uz = P[o + 5] - P[o + 2]
    const wx = P[o + 6] - P[o], wy = P[o + 7] - P[o + 1], wz = P[o + 8] - P[o + 2]
    // Clockwise winding in Unity's left-handed space: u x w points out.
    let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx
    const l = Math.hypot(nx, ny, nz) || 1
    nx /= l; ny /= l; nz /= l
    for (let m = 0; m < 3; m++) {
        N[o + m * 3] = nx; N[o + m * 3 + 1] = ny; N[o + m * 3 + 2] = nz
    }
}

/**
 * A vertex's colour, each ball's weighted by how much of the field it gives
 * there, and, unless facets, its normal: the field falls away outward, so
 * the normal is the gradient turned round.
 *
 * Averaging two colours far apart in hue lands near grey (gold and violet
 * make tan), so the average is pushed back out from grey until it is as
 * vivid as the colours it came from, weighted the same way: a join between
 * two bright colours is a third bright colour.
 */
function shade(balls: readonly Ball[], P: Float32Array, N: Float32Array, C: Float32Array, v: number, smooth: boolean): void {
    const o = v * 3
    const x = P[o], y = P[o + 1], z = P[o + 2]
    let gx = 0, gy = 0, gz = 0, r = 0, g = 0, b = 0, w = 0, vivid = 0
    for (let i = 0; i < balls.length; i++) {
        const ball = balls[i]
        const dx = x - ball.x, dy = y - ball.y, dz = z - ball.z
        const d2 = dx * dx + dy * dy + dz * dz + 1e-6
        const f = (ball.r * ball.r) / d2
        const s = f / d2
        gx += s * dx; gy += s * dy; gz += s * dz
        const f2 = f * f * f
        r += ball.color[0] * f2; g += ball.color[1] * f2; b += ball.color[2] * f2; w += f2
        vivid += chroma(ball.color[0], ball.color[1], ball.color[2]) * f2
    }
    if (smooth) {
        const l = Math.hypot(gx, gy, gz) || 1
        N[o] = gx / l; N[o + 1] = gy / l; N[o + 2] = gz / l
    }
    r /= w; g /= w; b /= w
    const have = chroma(r, g, b)
    if (have > 1e-4) {
        const grey = (r + g + b) / 3, k = (vivid / w) / have
        r = grey + (r - grey) * k; g = grey + (g - grey) * k; b = grey + (b - grey) * k
    }
    C[o] = Math.min(1, Math.max(0, r)); C[o + 1] = Math.min(1, Math.max(0, g)); C[o + 2] = Math.min(1, Math.max(0, b))
}

/** How far a colour is from grey: its largest channel less its smallest. */
export function chroma(r: number, g: number, b: number): number {
    return Math.max(r, g, b) - Math.min(r, g, b)
}
