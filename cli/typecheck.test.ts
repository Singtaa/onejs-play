import { describe, it, expect, afterEach } from "vitest"
import fs from "node:fs"
import path from "node:path"
import { init } from "./init.mjs"
import { typecheck } from "./game.mjs"
import { CART_COMPILER_OPTIONS } from "../build/cart-types.mjs"
import { makeTemp } from "./temp.mjs"

/**
 * ojplay typecheck checks a cart by the Play editor's rules. It used the
 * scaffold's strict, DOM-typed tsconfig, so the Ghost Hunt code that was clean
 * in the editor failed locally and agents added types to quiet it.
 */
const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })

function cart(source: string, { old = false, folder = "" } = {}) {
    const temp = makeTemp("oj-typecheck-")
    dirs.push(temp)
    const root = path.join(temp, folder)
    fs.mkdirSync(root, { recursive: true })
    if (old) {
        // A clone set up before the rules were shared: strict, with the DOM.
        fs.writeFileSync(path.join(root, "tsconfig.json"), JSON.stringify({
            compilerOptions: { target: "ES2022", lib: ["ES2022", "DOM"], strict: true, noEmit: true, jsx: "react-jsx", skipLibCheck: true, types: ["react"] },
            include: ["**/*"], exclude: ["node_modules"],
        }))
    } else {
        init(root)
    }
    fs.symlinkSync(path.resolve(import.meta.dirname, "../node_modules"), path.join(root, "node_modules"), "junction")
    fs.writeFileSync(path.join(root, "index.tsx"), source)
    return root
}

// What a learner writes in the editor and the editor accepts.
const LOOSE = [
    "import { useRef } from \"react\"",
    "export function Box() {",
    "    const ref = useRef(null)",
    "    const move = (x) => { ref.current.style.left = x }",
    "    setTimeout(() => move(3), 10)",
    "    console.log(ref)",
    "    return null",
    "}",
].join("\n")
const DOM = "document.title = \"x\"\nexport {}\n"

describe("ojplay typecheck", () => {
    it("writes the editor's rules into a new clone's tsconfig", () => {
        const root = makeTemp("oj-init-")
        dirs.push(root)
        init(root)
        const options = JSON.parse(fs.readFileSync(path.join(root, "tsconfig.json"), "utf8")).compilerOptions
        expect(options.strict).toBe(CART_COMPILER_OPTIONS.strict)
        expect(options.lib).toEqual(CART_COMPILER_OPTIONS.lib)
        expect(options.target).toBe(CART_COMPILER_OPTIONS.target)
        expect(fs.readFileSync(path.join(root, ".oj", "host.d.ts"), "utf8")).toMatch(/declare const console/)
    })

    it("leaves a cart's Node programs in server and tools to tsconfigs of their own", () => {
        const NODE = "import fs from \"node:fs\"\nprocess.stdout.write(String(fs.existsSync(\".\")))\n"
        const root = cart(LOOSE)
        for (const folder of ["server", "tools"]) {
            fs.mkdirSync(path.join(root, folder))
            fs.writeFileSync(path.join(root, folder, "main.ts"), NODE)
        }
        expect(typecheck(root, { quiet: true })).toBe(0)
        // The same program anywhere else is cart code, and a cart has no Node.
        fs.mkdirSync(path.join(root, "scripts"))
        fs.writeFileSync(path.join(root, "scripts", "main.ts"), NODE)
        expect(typecheck(root, { quiet: true })).not.toBe(0)
    })

    it("passes what the editor passes", () => {
        expect(typecheck(cart(LOOSE), { quiet: true })).toBe(0)
    }, 60_000)

    it("fails what the editor fails: there is no DOM in a cart", () => {
        expect(typecheck(cart(DOM), { quiet: true })).not.toBe(0)
    }, 60_000)

    it("leaves a OneJS app in a Unity project to its own globals and tsconfig", () => {
        const root = cart("console.log(1)\nexport {}\n", { old: true })
        fs.mkdirSync(path.join(root, "types"))
        fs.writeFileSync(path.join(root, "types", "global.d.ts"), "declare const console: { log(...a: unknown[]): void }\n")
        expect(typecheck(root, { quiet: true })).toBe(0)
        expect(fs.existsSync(path.join(root, ".oj", "host.d.ts"))).toBe(false)
    }, 60_000)

    it("checks an older clone by the editor's rules too, its own tsconfig notwithstanding", () => {
        expect(typecheck(cart(LOOSE, { old: true }), { quiet: true })).toBe(0)
        expect(typecheck(cart(DOM, { old: true }), { quiet: true })).not.toBe(0)
    }, 60_000)

    // On Windows tsc.cmd was started through a shell with nothing quoted: "'C:\\...\\Cheese' is not recognized" (25 Dec 2026).
    describe("in a folder with a space and an ampersand in its name", () => {
        const folder = "Cheese Wheel & Co"

        it("passes a clean cart and fails a wrong one", () => {
            expect(typecheck(cart("export const n: number = 1\n", { folder }), { quiet: true })).toBe(0)
            expect(typecheck(cart("export const n: number = \"one\"\n", { folder }), { quiet: true })).not.toBe(0)
        }, 60_000)

        it("does the same for a OneJS app in a Unity project", () => {
            const app = (source: string) => {
                const root = cart(source, { folder, old: true })
                fs.mkdirSync(path.join(root, "types"))
                fs.writeFileSync(path.join(root, "types", "global.d.ts"), "declare const CS: any\n")
                return root
            }
            expect(typecheck(app("export const n: number = 1\n"), { quiet: true })).toBe(0)
            expect(typecheck(app("export const n: number = \"one\"\n"), { quiet: true })).not.toBe(0)
        }, 60_000)
    })
})
