import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import { assetNames, contentTypeOf, isAssetName, isUploadableAsset, resolveAsset, unservableAssets, validAssetName } from "./assets.mjs"
import { serve } from "./local.mjs"
import { makeTemp } from "./temp.mjs"

/**
 * The site's asset rule, as `ojplay run` applies it (#3). The name cases are the
 * site's own (PlaySite/src/media.ts): what a push stores and the origin
 * serves, so a cart that loads a sound here loads it live.
 */

function cart(files: Record<string, string>): string {
    const dir = makeTemp("oj-assets-")
    for (const [name, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
        fs.writeFileSync(path.join(dir, name), text)
    }
    return dir
}

describe("the site's asset name rule", () => {
    it("serves a cart's sounds, images and fonts by their path from its root", () => {
        for (const name of ["pop.wav", "art/bg.png", "a/b/c/d/e/f.ogg", "fonts/Inter-Bold.woff2", ".oj/covers/1.jpg"]) {
            expect(validAssetName(name), name).toBe(true)
        }
    })

    it("never serves the assets/ folder, which the runtime strips from every name", () => {
        expect(validAssetName("assets/pop.wav")).toBe(false)
        // Only as the first segment: a deeper folder of that name is a folder.
        expect(validAssetName("sfx/assets/pop.wav")).toBe(true)
    })

    it("refuses what a key must never be", () => {
        for (const name of ["../pop.wav", "a/../pop.wav", "/pop.wav", "a//pop.wav", ".hidden/pop.wav", "x/.oj/pop.wav",
            "a..b.wav", "a b.wav", "a/b/c/d/e/f/g.wav", `${"a".repeat(117)}.wav`, "index.tsx", "logo.svg", "clip.mp4"]) {
            expect(validAssetName(name), name).toBe(false)
        }
    })

    it("stores png and jpeg images only, and every sound and font", () => {
        expect(isUploadableAsset("a.png")).toBe(true)
        expect(isUploadableAsset("a.JPG")).toBe(true)
        expect(isUploadableAsset("a.webp")).toBe(false)
        expect(isUploadableAsset("a.gif")).toBe(false)
        expect(isUploadableAsset("a.mp3")).toBe(true)
        expect(isUploadableAsset("a.otf")).toBe(true)
        expect(contentTypeOf("a.wav")).toBe("audio/wav")
    })
})

describe("resolving /assets/<name> in a cart folder", () => {
    const root = cart({
        "pop.wav": "RIFF", "art/bg.png": "png", "assets/boom.wav": "RIFF", "Loud.wav": "RIFF", "old.webp": "webp",
    })

    it("finds a file by its exact path from the root", () => {
        expect(resolveAsset(root, "pop.wav").file).toBe(path.join(root, "pop.wav"))
        expect(resolveAsset(root, "art/bg.png").file).toBe(path.join(root, "art", "bg.png"))
    })

    it("does not find a file kept under assets/, and says where it is and what to do", () => {
        const byStripped = resolveAsset(root, "boom.wav")
        expect(byStripped.file).toBeUndefined()
        expect(byStripped.reason).toMatch(/one at assets\/boom\.wav.*move it up to boom\.wav/)
        expect(resolveAsset(root, "assets/boom.wav").reason).toMatch(/never serves a file inside an assets\/ folder/)
    })

    it("matches names case-sensitively, as the site's keys do, on any disk", () => {
        expect(resolveAsset(root, "Loud.wav").file).toBeDefined()
        expect(resolveAsset(root, "loud.wav").file).toBeUndefined()
    })

    it("refuses an image the site would not store", () => {
        expect(resolveAsset(root, "old.webp").reason).toMatch(/png or jpg/)
    })

    it("lists every asset file no request can reach", () => {
        const problems = unservableAssets(root)
        expect(problems).toHaveLength(2)
        expect(problems.join("\n")).toMatch(/assets\/boom\.wav/)
        expect(problems.join("\n")).toMatch(/old\.webp/)
        expect(unservableAssets(cart({ "pop.wav": "RIFF", "index.tsx": "" }))).toEqual([])
    })
})

describe("the local origin's /assets/", () => {
    // Served as the sound, a pointer stopped the whole page in Unity's alert.
    it("refuses a pointer git left for a stored file, and says what fetches it", async () => {
        const root = cart({ "roll.wav": `version https://git-lfs.github.com/spec/v1\noid sha256:${"a".repeat(64)}\nsize 176444\n`, "pop.wav": "RIFF" })
        const said: string[] = []
        const server = await serve({ runtime: root, root, manifest: {}, bundle: () => "", refused: (why: string) => said.push(why) })
        try {
            expect((await fetch(`${server.url}assets/pop.wav`)).status).toBe(200)
            expect((await fetch(`${server.url}assets/roll.wav`)).status).toBe(404)
            expect(said).toEqual([expect.stringMatching(/^roll\.wav: only git's pointer.* init fetches it\.$/)])
        } finally {
            server.close()
        }
    })

    it("fetches a StreamingAssets file the container lacks once, keeps it, and 404s one the site lacks", async () => {
        const runtime = cart({})
        const asked: string[] = []
        const server = await serve({
            runtime, root: runtime, manifest: { name: "t" }, bundle: () => "",
            fetchStreaming: async (rel: string) => { asked.push(rel); return rel.endsWith("m.wasm") ? Buffer.from("\0asm") : null },
        })
        try {
            const url = `${server.url}runtime/StreamingAssets/onejs/assets/@ojplay/wasm/m.wasm`
            expect(await (await fetch(url)).text()).toBe("\0asm")
            expect(await (await fetch(url)).text()).toBe("\0asm")
            expect(asked).toEqual(["StreamingAssets/onejs/assets/@ojplay/wasm/m.wasm"])
            expect(fs.existsSync(path.join(runtime, "StreamingAssets/onejs/assets/@ojplay/wasm/m.wasm"))).toBe(true)
            expect((await fetch(`${server.url}runtime/StreamingAssets/none.wasm`)).status).toBe(404)
            // Only StreamingAssets: the container's own files are fetched up front, never on demand.
            expect((await fetch(`${server.url}runtime/Other.wasm`)).status).toBe(404)
            expect(asked).toHaveLength(2)
        } finally {
            server.close()
        }
    })

    it("lists and serves a model pack whole, which the site's own table does not name", async () => {
        const bytes = Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 256))
        const root = cart({ "index.tsx": "" })
        fs.writeFileSync(path.join(root, "models.ojbundle"), bytes)
        expect(assetNames(root)).toContain("models.ojbundle")
        expect(isAssetName("models.ojbundle")).toBe(false)
        const server = await serve({ runtime: root, root, manifest: { name: "t" }, bundle: () => "" })
        try {
            const answer = await fetch(`${server.url}assets/models.ojbundle`)
            expect(answer.status).toBe(200)
            expect(answer.headers.get("content-type")).toBe("application/octet-stream")
            expect(Buffer.from(await answer.arrayBuffer()).equals(bytes)).toBe(true)
        } finally {
            server.close()
        }
    })

    it("serves by the rule, with the site's content type, and reports each refusal", async () => {
        const root = cart({ "pop.wav": "RIFF", "assets/boom.wav": "RIFF", "index.tsx": "secret" })
        const refused: string[] = []
        const server = await serve({ runtime: root, root, manifest: { name: "t" }, bundle: () => "", refused: (r: string) => refused.push(r) })
        try {
            const ok = await fetch(`${server.url}assets/pop.wav`)
            expect(ok.status).toBe(200)
            expect(ok.headers.get("content-type")).toBe("audio/wav")
            expect(await ok.text()).toBe("RIFF")
            // Before #3 all three of these were served: any file, by any path.
            for (const name of ["boom.wav", "assets/boom.wav", "index.tsx"]) {
                expect((await fetch(`${server.url}assets/${name}`)).status, name).toBe(404)
            }
            expect(refused).toHaveLength(3)
        } finally {
            server.close()
        }
    })
})
