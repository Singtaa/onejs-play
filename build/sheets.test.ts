import { describe, expect, it } from "vitest"
import path from "node:path"
import * as esbuild from "esbuild"
import { buildGame } from "./game.mjs"

const WORKING_DIR = path.parse(process.cwd()).root || "/"
const SHEET = (px: number) => `.box { width: ${px}px; }\n`
const VIEW = (from: string) => `import styles from "${from}"\nexport const box = styles.box\n`

/** Builds a cart, runs it, and gives back what it exports and the sheets it put on the panel, by name. */
async function run(files: { name: string, text: string }[], options = {}) {
    const built = await buildGame(esbuild, files, "index.ts", { workingDir: WORKING_DIR, ...options })
    const sheets: [string, string][] = []
    const exports = new Function("compileStyleSheet", "__ojExternals", built.code + "\nreturn __exports")(
        (uss: string, name: string) => sheets.push([name, uss]), { oj: {} }) as Record<string, string>
    return { exports, sheets, code: built.code }
}

/*
 * The panel keeps one sheet a name, and a class is its sheet's name hashed, so
 * two sheets that share a name dress each other's elements and the later one
 * takes the first off.
 */
describe("a cart's .module.uss sheets", () => {
    const TWO = [
        { name: "index.ts", text: `export { box as a } from "./a/view"\nexport { box as b } from "./b/view"\n` },
        { name: "a/view.ts", text: VIEW("./style.module.uss") },
        { name: "a/style.module.uss", text: SHEET(1) },
        { name: "b/view.ts", text: VIEW("./style.module.uss") },
        { name: "b/style.module.uss", text: SHEET(2) },
        { name: "oj.json", text: "{}" },
    ]

    it("keeps two of one file name in two folders apart", async () => {
        const { exports, sheets } = await run(TWO)
        expect(new Set(sheets.map(([name]) => name)).size).toBe(2)
        expect(exports.a).not.toBe(exports.b)
        expect(sheets.find(([, uss]) => uss.includes("1px"))![1]).toContain(exports.a)
        expect(sheets.find(([, uss]) => uss.includes("2px"))![1]).toContain(exports.b)
    })

    it("names them the same with an oj.json and without, and never as onejs-ui names its own", async () => {
        const files = [
            { name: "index.ts", text: VIEW("./src/components/Button/Button.module.uss") },
            { name: "src/components/Button/Button.module.uss", text: SHEET(3) },
        ]
        const bare = await run(files), listed = await run([...files, { name: "oj.json", text: "{}" }])
        expect(listed.code).toBe(bare.code)
        // onejs-ui's Button: the path in its own package.
        expect(listed.sheets.map(([name]) => name)).not.toContain("src/components/Button/Button.module.uss")
    })

    it("keeps a used cart's apart from the cart's own", async () => {
        const { exports, sheets } = await run([
            { name: "index.ts", text: `import own from "./style.module.uss"\nimport { box } from "@ann/kit"\nexport const mine = own.box, theirs = box\n` },
            { name: "style.module.uss", text: SHEET(1) },
        ], { carts: { uses: { "@ann/kit": "@ann/kit@1.0.0" }, carts: { "@ann/kit@1.0.0": {
            exports: "index.ts", uses: {},
            files: [{ name: "index.ts", text: VIEW("./style.module.uss") }, { name: "style.module.uss", text: SHEET(2) }, { name: "oj.json", text: "{}" }],
        } } } })
        expect(new Set(sheets.map(([name]) => name)).size).toBe(2)
        expect(exports.mine).not.toBe(exports.theirs)
    })

    it("says which sheet is not there", async () => {
        await expect(run([{ name: "index.ts", text: VIEW("./gone/style.module.uss") }]))
            .rejects.toMatchObject({ message: expect.stringContaining("./gone/style.module.uss") })
    })
})
