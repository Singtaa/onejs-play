// How far back an orbit camera stands for every point to be in the picture.
//
// Each point is put in the camera's own frame, across, up and along the view,
// for a camera at the orbit's yaw and pitch. At distance d a point at depth z
// past the target is in the picture when its offset across is within
// (d + z) tan(half the horizontal field) and its offset up within
// (d + z) tan(half the vertical one), so each point asks for
// d >= |offset| / tan - z on both axes, and the answer is the most any asks.

export type Vec3 = readonly [number, number, number]

export interface View {
    /** Degrees, as useOrbit's. */
    yaw: number
    pitch: number
    /** The vertical field of view, degrees. */
    fov: number
    /** Width over height. */
    aspect: number
    /** The share of the picture's width and of its height the points may use, so they keep clear of the edges and the panel. */
    fill: readonly [number, number]
}

const RAD = Math.PI / 180

/**
 * The distance from `target` that frames points `positions` (x, y, z each),
 * reading every `stride`th of the first `count` and passing over any lower
 * than `lowest`, or `least` when that is more.
 */
export function fitDistance(positions: ArrayLike<number>, count: number, stride: number, target: Vec3, view: View, least: number, lowest = -Infinity): number {
    const yaw = view.yaw * RAD, pitch = view.pitch * RAD
    const sy = Math.sin(yaw), cy = Math.cos(yaw), sp = Math.sin(pitch), cp = Math.cos(pitch)
    // From the eye toward the target, across it, and up it.
    const fx = sy * cp, fy = -sp, fz = cy * cp
    const rx = cy, rz = -sy
    const ux = sy * sp, uy = cp, uz = cy * sp
    const tanV = Math.tan(view.fov * RAD / 2) * view.fill[1]
    const tanH = Math.tan(view.fov * RAD / 2) * view.aspect * view.fill[0]
    let d = least
    for (let i = 0; i < count; i += Math.max(1, stride)) {
        if (positions[i * 3 + 1] < lowest) continue
        const px = positions[i * 3] - target[0], py = positions[i * 3 + 1] - target[1], pz = positions[i * 3 + 2] - target[2]
        const z = px * fx + py * fy + pz * fz
        const across = Math.abs(px * rx + pz * rz)
        const up = Math.abs(px * ux + py * uy + pz * uz)
        d = Math.max(d, across / tanH - z, up / tanV - z)
    }
    return d
}

/**
 * Where an eased value is after `dt` seconds of heading for `goal` at `rate`
 * (a second's worth of the gap closes by 1 - e^-rate).
 */
export function ease(value: number, goal: number, rate: number, dt: number): number {
    return goal + (value - goal) * Math.exp(-rate * dt)
}
