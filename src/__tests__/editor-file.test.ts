import { describe, it, expect, vi, afterEach } from "vitest"
import { currentEditorFile, watchEditorFile } from "../editor-file"

/**
 * useEditorFile(): the file the OJPlay editor has open, so a cart can render
 * what the learner is reading (a book shows the chapter selected in the
 * explorer). The site's editor frame keeps it in a host global; anywhere else
 * there is no editor and the answer is null. useEditorFile is
 * useSyncExternalStore over these two, driven here directly.
 */
type Host = { file(): string | null, listen(fn: (file: string | null) => void): () => void }

function fakeHost(start: string | null) {
    let file = start
    let listeners: Array<(file: string | null) => void> = []
    const host: Host = {
        file: () => file,
        listen: (fn) => { listeners.push(fn); return () => { listeners = listeners.filter((f) => f !== fn) } },
    }
    const open = (next: string | null) => { file = next; listeners.forEach((fn) => fn(next)) }
    return { host, open, count: () => listeners.length }
}

const g = globalThis as { __ojEditorFile?: unknown }
afterEach(() => { delete g.__ojEditorFile })

describe("the file the editor has open", () => {
    it("is null where no editor shows the cart, and nothing ever changes", () => {
        const changed = vi.fn()
        const stop = watchEditorFile(changed)
        expect(currentEditorFile()).toBe(null)
        stop()
        expect(changed).not.toHaveBeenCalled()
    })

    it("follows the editor, and stops when the component goes", () => {
        const f = fakeHost("chapters/01-values.js")
        g.__ojEditorFile = f.host
        const changed = vi.fn()
        const stop = watchEditorFile(changed)
        expect(currentEditorFile()).toBe("chapters/01-values.js")
        f.open("chapters/02-names.js")
        expect(changed).toHaveBeenCalledTimes(1)
        expect(currentEditorFile()).toBe("chapters/02-names.js")
        stop()
        expect(f.count()).toBe(0)
    })

    it.each([
        ["a value", 7],
        ["an object without the two functions", { file: "a.js" }],
    ])("reads %s in the global as no editor", (_, value) => {
        g.__ojEditorFile = value
        expect(currentEditorFile()).toBe(null)
        expect(() => watchEditorFile(() => {})()).not.toThrow()
    })

    it("reads a host that answers something other than text as no file", () => {
        g.__ojEditorFile = { file: () => 7, listen: () => () => {} }
        expect(currentEditorFile()).toBe(null)
    })
})
