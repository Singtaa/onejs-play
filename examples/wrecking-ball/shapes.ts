// Meshes made from numbers: a box and a ball, with normals, each triangle
// wound clockwise seen from outside, as Unity draws a front face.

export interface Shape {
    positions: number[]
    normals: number[]
    indices: number[]
}

/** A box `w` by `h` by `d` metres about its centre, flat on every face. */
export function box(w: number, h: number, d: number): Shape {
    const out: Shape = { positions: [], normals: [], indices: [] }
    const x = w / 2, y = h / 2, z = d / 2
    // Each face: its normal, and two edges along it that make it up.
    const faces: [number[], number[], number[]][] = [
        [[1, 0, 0], [0, 0, 1], [0, 1, 0]],
        [[-1, 0, 0], [0, 1, 0], [0, 0, 1]],
        [[0, 1, 0], [1, 0, 0], [0, 0, 1]],
        [[0, -1, 0], [0, 0, 1], [1, 0, 0]],
        [[0, 0, 1], [0, 1, 0], [1, 0, 0]],
        [[0, 0, -1], [1, 0, 0], [0, 1, 0]],
    ]
    for (const [n, u, v] of faces) {
        const base = out.positions.length / 3
        for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
            out.positions.push(
                (n[0] + u[0] * su + v[0] * sv) * x,
                (n[1] + u[1] * su + v[1] * sv) * y,
                (n[2] + u[2] * su + v[2] * sv) * z,
            )
            out.normals.push(n[0], n[1], n[2])
        }
        out.indices.push(base, base + 2, base + 1, base, base + 3, base + 2)
    }
    return out
}

/** A ball of `radius`, `rings` bands from pole to pole. */
export function ball(radius: number, rings = 24): Shape {
    const out: Shape = { positions: [], normals: [], indices: [] }
    const around = rings * 2
    for (let i = 0; i <= rings; i++) {
        const lat = (i / rings) * Math.PI
        for (let j = 0; j <= around; j++) {
            const lon = (j / around) * Math.PI * 2
            const nx = Math.sin(lat) * Math.cos(lon), ny = Math.cos(lat), nz = Math.sin(lat) * Math.sin(lon)
            out.positions.push(nx * radius, ny * radius, nz * radius)
            out.normals.push(nx, ny, nz)
        }
    }
    for (let i = 0; i < rings; i++) {
        for (let j = 0; j < around; j++) {
            const a = i * (around + 1) + j, b = a + around + 1
            out.indices.push(a, a + 1, b, a + 1, b + 1, b)
        }
    }
    return out
}
