/**
 * The style sheets a cart brings, kept apart from the container's own.
 *
 * Both go on the one panel, by name, through the host's compileStyleSheet, and
 * a second sheet of a name replaces the first. The container carries onejs-ui,
 * whose sheets are compiled once, as the container loads, under names a cart
 * could use too ("src/components/Button/Button.module.uss"). So a cart's own
 * are named apart, and clearing after it removes what was compiled for it and
 * leaves onejs-ui's: they are never compiled again.
 */

type Compile = (uss: string, name?: string) => boolean

interface SheetHost {
    compileStyleSheet?: Compile
    removeStyleSheet?: (name: string) => boolean
}

export interface CartSheets {
    /** The compileStyleSheet a cart's bundle is given (evaluateBundle's `injected`). */
    readonly compile: Compile
    /** Takes off every sheet compiled since the container loaded, or since the last clear. */
    clear(): void
}

/**
 * Call once, when the container's own modules have run. From then on a sheet
 * is the cart's, the ones oj and onejs-ui compile for it included (the default
 * theme, a ThemeProvider's variables), so the host's function is watched too.
 */
export function createCartSheets(host: SheetHost = globalThis as SheetHost): CartSheets {
    const names = new Set<string>()
    const compile = host.compileStyleSheet
    const watched: Compile = (uss, name = "inline") => {
        names.add(name)
        return compile?.(uss, name) ?? false
    }
    if (compile !== undefined) host.compileStyleSheet = watched
    return {
        compile: (uss, name = "inline") => watched(uss, `cart/${name}`),
        clear() {
            for (const name of names) host.removeStyleSheet?.(name)
            names.clear()
        },
    }
}
