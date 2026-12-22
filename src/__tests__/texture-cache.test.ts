import { describe, it, expect, vi, beforeEach } from "vitest"

/**
 * Shipping Files says textures are cached by URL, so a second component asking
 * for the same file does not pay for the bytes again. Nothing cached them: every
 * useTexture mount fetched and decoded a new texture.
 */
let fetches = 0
let fail = false
let asked: unknown
vi.mock("onejs-unity/assets", () => ({
    loadImageAsync: async (url: string, options?: unknown) => {
        fetches++
        asked = options
        if (fail) throw new Error(`no ${url}`)
        return { url, n: fetches }
    },
    loadTextAsync: async () => "",
}))

const { loadTexture, setAssetBase, setAssetMap, textureIdentity } = await import("../asset")

describe("loadTexture", () => {
    beforeEach(() => { fetches = 0; fail = false; setAssetBase("https://abc123.onejsusercontent.com/assets") })

    it("fetches a file once however many ask for it", async () => {
        const [a, b] = await Promise.all([loadTexture("glow.png"), loadTexture("./glow.png")])
        expect(a).toBe(b)
        expect(await loadTexture("glow.png")).toBe(a)
        expect(fetches).toBe(1)
    })

    it("asks for a texture that keeps no pixels in memory, since nothing in oj reads them there", async () => {
        await loadTexture("glow.png")
        expect(asked).toEqual({ readable: false })
    })

    it("asks again after a failure, so a file added later loads", async () => {
        fail = true
        await expect(loadTexture("late.png")).rejects.toThrow()
        fail = false
        await expect(loadTexture("late.png")).resolves.toBeTruthy()
        expect(fetches).toBe(2)
    })

    it("starts over when the host changes, which is every Run", async () => {
        await loadTexture("glow.png")
        setAssetBase("https://abc123.onejsusercontent.com/assets")
        await loadTexture("glow.png")
        expect(fetches).toBe(2)
    })
})

// A ground's light is baked with its pictures' colours, so its fingerprint names them (scene.mesh texture and splat).
describe("textureIdentity", () => {
    it("is the name a texture was loaded by, with its contents' hash where the build's map has one", async () => {
        setAssetBase("https://abc123.onejsusercontent.com/assets")
        expect(textureIdentity(await loadTexture("./grass.png"))).toBe("grass.png")
        setAssetMap({ "grass.png": ["a".repeat(64), 100] })
        expect(textureIdentity(await loadTexture("grass.png"))).toBe(`grass.png#${"a".repeat(64)}`)
        expect(textureIdentity({} as any), "a texture from anywhere else").toBeNull()
        setAssetMap(null)
    })
})
