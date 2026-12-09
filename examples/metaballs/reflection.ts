// The surface as a mirror floor shows it: every vertex flipped through the
// floor's height, drawn under a floor that lets part of it through. A mirror
// turns a shape inside out, so each triangle's last two corners swap to keep
// its front facing outward.

import { MAX_TRIANGLES, type Surface } from "./surface"

export interface Mirror {
    positions: Float32Array
    normals: Float32Array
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
    return { positions: new Float32Array(vertices * 3), normals: new Float32Array(vertices * 3), indices }
}

/** Writes the surface's live vertices into `mirror`, flipped through the plane y = `floor`. */
export function reflect(surface: Surface, floor: number, mirror: Mirror): void {
    const n = surface.vertices * 3
    const P = surface.positions, N = surface.normals
    const MP = mirror.positions, MN = mirror.normals
    for (let i = 0; i < n; i += 3) {
        MP[i] = P[i]
        MP[i + 1] = 2 * floor - P[i + 1]
        MP[i + 2] = P[i + 2]
        MN[i] = N[i]
        MN[i + 1] = -N[i + 1]
        MN[i + 2] = N[i + 2]
    }
}
