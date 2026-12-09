// The surface as a glossy floor shows it: every vertex flipped through the
// floor's height, drawn under a floor that lets part of it through. A mirror
// turns a shape inside out, so each triangle's last two corners swap to keep
// its front facing outward. A floor that is not a perfect mirror shows a thing
// clearly where it touches and loses it with height, so each vertex fades
// with how far above the floor its original is: little at first, then
// quickly, as a bell curve falls, so what stands high leaves no ghost. It
// fades by its alpha rather than its colour, since chrome with no colour
// still mirrors the sky at its rim.

import { MAX_TRIANGLES, type Surface } from "./surface"

export interface Mirror {
    positions: Float32Array
    normals: Float32Array
    /** r, g, b and a a vertex: the surface's colour, and how much of it the floor shows. */
    colors: Float32Array
    indices: Uint32Array
}

export function createMirror(): Mirror {
    const vertices = MAX_TRIANGLES * 3
    const indices = new Uint32Array(vertices)
    for (let i = 0; i < vertices; i += 3) {
        indices[i] = i
        indices[i + 1] = i + 2
        indices[i + 2] = i + 1
    }
    return { positions: new Float32Array(vertices * 3), normals: new Float32Array(vertices * 3), colors: new Float32Array(vertices * 4), indices }
}

/**
 * Writes the surface's live vertices into `mirror`, flipped through the plane
 * y = `floor`, each with alpha e^-(h / falloff)^2 for an original h metres
 * above the floor.
 */
export function reflect(surface: Surface, floor: number, falloff: number, mirror: Mirror): void {
    const n = surface.vertices * 3
    const P = surface.positions, N = surface.normals, C = surface.colors
    const MP = mirror.positions, MN = mirror.normals, MC = mirror.colors
    for (let i = 0, o = 0; i < n; i += 3, o += 4) {
        const height = P[i + 1] - floor
        MP[i] = P[i]
        MP[i + 1] = floor - height
        MP[i + 2] = P[i + 2]
        MN[i] = N[i]
        MN[i + 1] = -N[i + 1]
        MN[i + 2] = N[i + 2]
        const h = Math.max(0, height) / falloff
        MC[o] = C[i]
        MC[o + 1] = C[i + 1]
        MC[o + 2] = C[i + 2]
        MC[o + 3] = Math.exp(-h * h)
    }
}
