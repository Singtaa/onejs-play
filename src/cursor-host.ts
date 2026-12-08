import { cursorPixels1x, type CursorHost } from "./cursor"
import { destroyTexture, uploadRGBA } from "./tex/upload"

/** Apply a CSS image cursor to the host's game canvas. */
export function createDomCursorHost(target: any): CursorHost | undefined {
    if (target === null) return undefined
    const original = target.style.getPropertyValue("cursor")
    const priority = target.style.getPropertyPriority("cursor")
    const canvas = target.ownerDocument.createElement("canvas")
    const context = canvas.getContext("2d")
    if (context === null) return undefined

    const pngUrl = (size: number, pixels: Uint8Array): string => {
        canvas.width = size
        canvas.height = size
        const image = context.createImageData(size, size)
        image.data.set(pixels)
        context.putImageData(image, 0, 0)
        return `url("${canvas.toDataURL("image/png")}")`
    }

    let applied = false
    return image => {
        if (image === null) {
            if (!applied) return
            applied = false
            if (original === "") target.style.removeProperty("cursor")
            else target.style.setProperty("cursor", original, priority)
            return
        }
        const [x, y] = image.hotspot
        const low = pngUrl(32, cursorPixels1x(image))
        const fallback = `${low} ${x} ${y}, auto`
        target.style.setProperty("cursor", fallback, priority)
        applied = true
        if (image.size === 64) {
            const high = pngUrl(64, image.rgba)
            target.style.setProperty("cursor", `image-set(${low} 1x, ${high} 2x) ${x} ${y}, ${fallback}`, priority)
        }
    }
}

/** Standalone Unity reads the cursor at the system's native pointer position. */
export function createUnityCursorHost(unity: any): CursorHost | undefined {
    if (unity?.Cursor === undefined) return undefined
    let current: unknown = null
    return image => {
        if (image === null && current === null) return
        const next = image === null ? null : uploadRGBA(32, 32, cursorPixels1x(image), false)
        const [x, y] = image?.hotspot ?? [0, 0]
        try {
            unity.Cursor.SetCursor(next, new unity.Vector2(x, y), unity.CursorMode.Auto)
        } catch (error) {
            if (next !== null) destroyTexture(next)
            throw error
        }
        if (current !== null) destroyTexture(current)
        current = next
    }
}
