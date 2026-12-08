import { afterEach, describe, expect, it, vi } from "vitest"
import { bindCursorHost, cursorPixels1x, setCursor, type CursorImage } from "../cursor"
import { createDomCursorHost, createUnityCursorHost } from "../cursor-host"

const image: CursorImage = { size: 32, rgba: new Uint8Array(32 * 32 * 4), hotspot: [3, 7] }

afterEach(() => {
    bindCursorHost(undefined)
    vi.unstubAllGlobals()
})

describe("setCursor", () => {
    it("sets and clears through the current host and clears on dispose", () => {
        const host = vi.fn()
        const dispose = bindCursorHost(host)
        setCursor(image)
        setCursor(null)
        setCursor(image)
        dispose()
        expect(host.mock.calls).toEqual([[image], [null], [image], [null]])
        expect(() => setCursor(image)).toThrow("does not support")
    })

    it("keeps malformed bytes and hotspots out of the host", () => {
        const host = vi.fn()
        bindCursorHost(host)
        expect(() => setCursor({ ...image, size: 64 })).toThrow("RGBA8")
        expect(() => setCursor({ ...image, hotspot: [32, 0] })).toThrow("hotspot")
        expect(host).not.toHaveBeenCalled()
    })

    it("samples 2x art into the matching logical pixels", () => {
        const rgba = new Uint8Array(64 * 64 * 4)
        rgba[(14 * 64 + 6) * 4] = 128
        expect(cursorPixels1x({ ...image, size: 64, rgba })[(7 * 32 + 3) * 4]).toBe(128)
    })

    it("preserves the browser fallback, density, hotspot and previous CSS", () => {
        const setProperty = vi.fn()
        const encode = vi.fn(function (this: { width: number }) { return `data:image/png;base64,${this.width}` })
        const context = {
            createImageData: (width: number, height: number) => ({ data: new Uint8Array(width * height * 4) }),
            putImageData: vi.fn(),
        }
        const canvas = { getContext: () => context, toDataURL: encode }
        const target = {
            ownerDocument: { createElement: () => canvas },
            style: { getPropertyValue: () => "crosshair", getPropertyPriority: () => "important", setProperty },
        }
        const host = createDomCursorHost(target)!
        host({ ...image, size: 64, rgba: new Uint8Array(64 * 64 * 4) })
        expect(setProperty).toHaveBeenNthCalledWith(1, "cursor", 'url("data:image/png;base64,32") 3 7, auto', "important")
        expect(setProperty.mock.calls[1]?.[1]).toContain('url("data:image/png;base64,64") 2x) 3 7')
        host(null)
        expect(setProperty).toHaveBeenLastCalledWith("cursor", "crosshair", "important")
    })

    it("sets Unity's Auto cursor and releases textures on replacement and clear", () => {
        class Texture2D {
            LoadRawTextureData() {}
            Apply() {}
        }
        class Vector2 {
            constructor(readonly x: number, readonly y: number) {}
        }
        const set = vi.fn()
        const destroy = vi.fn()
        const unity = {
            Cursor: { SetCursor: set }, CursorMode: { Auto: 1 }, Vector2, Texture2D,
            TextureFormat: { RGBA32: 4 }, Object: { Destroy: destroy },
            FilterMode: { Bilinear: 1 }, TextureWrapMode: { Clamp: 1 },
        }
        vi.stubGlobal("CS", { UnityEngine: unity })
        const host = createUnityCursorHost(unity)!
        host(image)
        host(image)
        host(null)
        expect(set.mock.calls[0]).toEqual([expect.any(Texture2D), new Vector2(3, 7), 1])
        expect(set).toHaveBeenLastCalledWith(null, new Vector2(0, 0), 1)
        expect(destroy.mock.calls).toEqual([[set.mock.calls[0]?.[0]], [set.mock.calls[1]?.[0]]])
    })
})
