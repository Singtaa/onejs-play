import { afterEach, describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import { makeTemp } from "./temp.mjs"
import { npm } from "./unity.mjs"

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })

describe("npm for a OneJS app (init --unity, add --unity)", () => {
    it("runs in a folder with a space and an ampersand in its name, and answers npm's exit code", () => {
        const root = path.join(makeTemp("oj-npm-"), "Cheese Wheel & Co")
        dirs.push(path.dirname(root))
        fs.mkdirSync(root)
        fs.writeFileSync(path.join(root, "build.mjs"), "import fs from \"node:fs\"\nfs.writeFileSync(\"built.txt\", \"yes\")\n")
        fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "wheel", private: true, scripts: { build: "node build.mjs", broken: "node missing.mjs" } }))
        expect(npm(root, ["run", "build"])).toBe(0)
        expect(fs.readFileSync(path.join(root, "built.txt"), "utf8")).toBe("yes")
        expect(npm(root, ["run", "broken"])).not.toBe(0)
    }, 60_000)
})
