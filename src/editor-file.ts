/**
 * `useEditorFile()`: the file the OJPlay editor has open.
 *
 * A cart that teaches renders what the learner is reading: a book shows the
 * chapter selected in the explorer, a shader lesson the file being tuned. The
 * answer is the file's path as the explorer names it
 * (`"chapters/02-names.js"`), and the component renders again whenever the
 * learner opens another one.
 *
 * Null where no editor shows the cart: its own page, an embed, Unity. Null
 * also while the editor shows something that is not one of this cart's files,
 * such as an image or a file from a cart this one uses. So a cart that follows
 * the editor still needs something to show on its own, the way a book has a
 * cover.
 *
 * WHERE IT COMES FROM. The site's editor frame keeps the open file in a host
 * global (PlaySite src/routes/sandbox.ts, editorFileHost) that this finds by
 * name, as show finds its receiver. The editor tells the frame as it starts
 * and on every change, so the first render already has it.
 */
import { useSyncExternalStore } from "react"

interface EditorFileHost {
    file(): unknown
    listen(fn: () => void): () => void
}

function host(): EditorFileHost | null {
    const found = (globalThis as { __ojEditorFile?: unknown }).__ojEditorFile
    if (typeof found !== "object" || found === null) return null
    const h = found as Partial<EditorFileHost>
    return typeof h.file === "function" && typeof h.listen === "function" ? h as EditorFileHost : null
}

/** The open file now, or null. useEditorFile's snapshot. */
export function currentEditorFile(): string | null {
    const file = host()?.file()
    return typeof file === "string" ? file : null
}

/** Calls `changed` whenever the open file changes; returns the stop. useEditorFile's subscribe. */
export function watchEditorFile(changed: () => void): () => void {
    const h = host()
    return h === null ? () => {} : h.listen(() => changed())
}

/** The file the OJPlay editor has open, or null where no editor shows this cart. */
export function useEditorFile(): string | null {
    return useSyncExternalStore(watchEditorFile, currentEditorFile, currentEditorFile)
}
