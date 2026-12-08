/** An RGBA8 cursor in top-left row order, sized to 32 logical pixels. */
export interface CursorImage {
    /** 32 for a 1x image or 64 for a 2x image. */
    readonly size: 32 | 64
    readonly rgba: Uint8Array
    /** The click point in logical pixels from the top left, each from 0 through 31. */
    readonly hotspot: readonly [x: number, y: number]
}

export type CursorHost = (image: CursorImage | null) => void

let host: CursorHost | undefined

/** Install the current runtime's cursor and restore it when that runtime stops. */
export function bindCursorHost(next: CursorHost | undefined): () => void {
    host = next
    return () => {
        if (host !== next) return
        host = undefined
        next?.(null)
    }
}

/** Set the platform cursor. Pass null to restore the host cursor. */
export function setCursor(image: CursorImage | null): void {
    if (image === null) {
        host?.(null)
        return
    }
    if (host === undefined) throw new Error("[oj] setCursor: this host does not support custom cursors")
    const { size, rgba, hotspot } = image
    if ((size !== 32 && size !== 64) || !(rgba instanceof Uint8Array) || rgba.length !== size * size * 4) {
        throw new TypeError("[oj] setCursor: expected a 32×32 or 64×64 RGBA8 image")
    }
    if (!Array.isArray(hotspot) || hotspot.length !== 2 ||
        ![hotspot[0], hotspot[1]].every(value => Number.isInteger(value) && value >= 0 && value < 32)) {
        throw new TypeError("[oj] setCursor: hotspot must be two integers in 0 through 31")
    }
    host({ size, rgba, hotspot })
}

/** Take the top-left pixel of each 2×2 block for the 1x rendering of 2x art. */
export function cursorPixels1x(image: CursorImage): Uint8Array {
    if (image.size === 32) return image.rgba
    const pixels = new Uint8Array(32 * 32 * 4)
    for (let y = 0; y < 32; y++) {
        for (let x = 0; x < 32; x++) {
            const offset = (y * 64 + x) * 8
            pixels.set(image.rgba.subarray(offset, offset + 4), (y * 32 + x) * 4)
        }
    }
    return pixels
}
