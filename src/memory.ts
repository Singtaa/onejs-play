/**
 * memoryCounts: what is alive in the runtime and what it costs, counted in C#
 * (OneJS.LiveObjects) in one call.
 */

import { csMissing } from "./cs-host"

/** Objects of one name together: a mesh's or picture's name, a material's shader, or a held object's C# type. */
export interface MemoryEntry {
    readonly name: string
    readonly count: number
    /** Bytes in the game's own memory, which in a browser everything shares (2 GB). */
    readonly heapBytes: number
    /** Bytes on the graphics side, which are not in it. */
    readonly gpuBytes: number
}

export interface MemoryKind {
    readonly count: number
    readonly heapBytes: number
    readonly gpuBytes: number
    /** The entries that cost the most, or number the most where none has a size. */
    readonly largest: readonly MemoryEntry[]
}

export interface MemoryCounts {
    readonly meshes: MemoryKind
    /** Pictures, but for the ones drawn into, which are `renderTextures`. */
    readonly textures: MemoryKind
    readonly renderTextures: MemoryKind
    readonly materials: MemoryKind
    readonly gameObjects: MemoryKind
    /** Compute buffers made and not disposed. */
    readonly buffers: MemoryKind
    /** The clips loaded, by name. The engine has no size for one, so their bytes are 0. */
    readonly animationClips: MemoryKind
    readonly audioClips: MemoryKind
    /** The runtime's objects the game still holds, by type, and how many of them are already destroyed. */
    readonly handles: { readonly count: number; readonly destroyed: number; readonly largest: readonly MemoryEntry[] }
    /** The engine's and the C# heaps in bytes: used, taken from the system, and taken but free. */
    readonly heap: {
        readonly engineUsed: number; readonly engineReserved: number; readonly engineFree: number
        readonly scriptUsed: number; readonly scriptReserved: number
    }
}

let said = false

/**
 * What is alive now, with the `largest` entries of each kind (10 unless given),
 * or null on a host too old to count. For finding what a game forgot to let go
 * of: count, enter a level, leave it, wait a few seconds, and count again. It
 * walks everything loaded, so call it in a check and not every frame. The
 * runtime's own objects are counted too, so compare two counts.
 */
export function memoryCounts(largest = 10): MemoryCounts | null {
    if (!Number.isInteger(largest) || largest < 0) throw new Error(`[oj] memoryCounts takes how many entries to name, a whole number from 0 up, and got ${largest}`)
    try {
        return JSON.parse(String((globalThis as any).CS.OneJS.LiveObjects.CountJson(largest))) as MemoryCounts
    } catch (e) {
        if (!csMissing(e, "OneJS.LiveObjects", "CountJson")) throw e
        if (!said) console.warn("[oj] memoryCounts needs a newer OneJS: this host counts no live objects.")
        said = true
        return null
    }
}
