import { afterEach, describe, expect, it } from "vitest"
import { applyTheme, resetTheme } from "../theme"
import { createCartSheets, evaluateBundle } from "../container"

/** A panel that keeps sheets by name as QuickJSUIBridge does, with onejs-ui's Button on it. */
function panel() {
    const sheets = new Map<string, string>()
    const host = {
        compileStyleSheet: (uss: string, name = "inline") => { sheets.set(name, uss); return true },
        removeStyleSheet: (name: string) => sheets.delete(name),
    }
    host.compileStyleSheet("onejs-ui's", BUTTON)
    return { sheets, host }
}
const BUTTON = "src/components/Button/Button.module.uss"
const run = (code: string, compile: unknown) => evaluateBundle(code, { oj: {}, injected: { compileStyleSheet: compile } })

afterEach(() => { delete (globalThis as any).compileStyleSheet; resetTheme() })

describe("a cart's style sheets", () => {
    it("are gone after it, and onejs-ui's are not", () => {
        const { sheets, host } = panel()
        const cart = createCartSheets(host)
        run(`compileStyleSheet("a", "tailwind.uss"); compileStyleSheet("b")`, cart.compile)
        expect(sheets.size).toBe(3)
        cart.clear()
        expect([...sheets]).toEqual([[BUTTON, "onejs-ui's"]])
    })

    it("replace none of onejs-ui's of the same name", () => {
        const { sheets, host } = panel()
        const cart = createCartSheets(host)
        run(`compileStyleSheet("the cart's", "${BUTTON}")`, cart.compile)
        expect(sheets.get(BUTTON)).toBe("onejs-ui's")
        expect([...sheets.values()]).toContain("the cart's")
        cart.clear()
        expect([...sheets]).toEqual([[BUTTON, "onejs-ui's"]])
    })

    it("still replace the cart's own of the same name, as its hot swap does", () => {
        const { sheets, host } = panel()
        const cart = createCartSheets(host)
        cart.compile("one", "a.uss")
        cart.compile("two", "a.uss")
        expect([...sheets.values()]).toEqual(["onejs-ui's", "two"])
    })

    it("count the theme oj compiles for the cart, and the next cart gets it again", () => {
        const { sheets, host } = panel()
        ;(globalThis as any).compileStyleSheet = host.compileStyleSheet
        ;(globalThis as any).removeStyleSheet = host.removeStyleSheet
        const cart = createCartSheets()
        applyTheme()
        expect(sheets.has("oj/theme.uss")).toBe(true)
        cart.clear()
        resetTheme()
        expect([...sheets.keys()]).toEqual([BUTTON])
        applyTheme()
        expect(sheets.has("oj/theme.uss")).toBe(true)
        delete (globalThis as any).removeStyleSheet
    })

    it("are nothing on a host that compiles none", () => {
        const cart = createCartSheets({})
        expect(cart.compile("a", "b")).toBe(false)
        expect(() => cart.clear()).not.toThrow()
    })
})
