/** claimKeys: which presses the page's adapter keeps from the browser for a cart. */
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createDomInputAdapter } from "../adapter"
import { claimKeys } from "../claim-keys"
import { createContainerInput } from "../input"
import { createRuntime } from "../runtime"

const heard = new Map<string, (event: any) => void>()
const view = {
    document: { hidden: false, addEventListener() {}, removeEventListener() {} },
    addEventListener: (type: string, fn: (event: any) => void) => { heard.set(type, fn) },
    removeEventListener: (type: string) => { heard.delete(type) },
}

/** Where a press was kept from the browser, both of its events fired as a browser fires them. */
function press(code: string, key: string, mods: object = {}): string[] {
    const held: string[] = []
    for (const type of ["keydown", "keypress"]) heard.get(type)!({ code, key, ...mods, preventDefault: () => held.push(type) })
    return held
}

let detach: () => void
beforeEach(() => { detach = createDomInputAdapter(createContainerInput().sink, { view }) })
afterEach(() => { claimKeys([]); detach() })

describe("claimKeys", () => {
    it("keeps a claimed key from the browser, and no other", () => {
        expect(press("F1", "F1")).toEqual([])
        claimKeys(["F1", "Tab"])
        expect(press("F1", "F1")[0]).toBe("keydown")
        expect(press("Tab", "Tab")[0]).toBe("keydown")
        expect(press("F2", "F2")).toEqual([])
    })

    it("replaces the list each time, and gives all back for none", () => {
        claimKeys(["F1"])
        claimKeys(["F3"])
        expect(press("F1", "F1")).toEqual([])
        expect(press("F3", "F3")[0]).toBe("keydown")
        claimKeys([])
        expect(press("F3", "F3")).toEqual([])
    })

    it("holds a key that types at its keypress, so a text field still reads it", () => {
        claimKeys(["Slash", "KeyQ", "Enter"])
        expect(press("Slash", "/")).toEqual(["keypress"])
        expect(press("KeyQ", "q")).toEqual(["keypress"])
        expect(press("Enter", "Enter")).toEqual(["keypress"])
    })

    it("leaves a chord to the browser, but not a claimed modifier's own press", () => {
        claimKeys(["KeyR", "F5", "LeftAlt"])
        expect(press("KeyR", "r", { ctrlKey: true })).toEqual([])
        expect(press("F5", "F5", { metaKey: true })).toEqual([])
        expect(press("AltLeft", "Alt", { altKey: true })[0]).toBe("keydown")
    })

    it("takes the names input takes, and refuses a misspelled one without losing the list", () => {
        claimKeys(["q", "LeftArrow"])
        expect(press("KeyQ", "q")).toEqual(["keypress"])
        expect(() => claimKeys(["F1", "Fone"])).toThrow(/"Fone" is not a key name/)
        expect(press("KeyQ", "q")).toEqual(["keypress"])
        expect(press("F1", "F1")).toEqual([])
    })

    it("goes with the cart", () => {
        const oj = createRuntime({ width: 100, height: 100 } as any)
        claimKeys(["F1"])
        oj.dispose()
        expect(press("F1", "F1")).toEqual([])
    })
})
