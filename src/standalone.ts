/**
 * Running a game outside the container.
 *
 * A game written for OJPlay imports from "oj" and calls mount(). Inside the
 * container that works because the container built a runtime first. Ejected into
 * an ordinary OneJS project there is no container, and without this mount()
 * would throw: the promise on the site is "same source, no rewrite", and a
 * download that needs a rewrite to start is not that.
 *
 * So mount() stands one up on demand. It is the same runtime the container
 * builds, minus the parts that only make sense when hosting untrusted code:
 *
 *   - No global shadowing. An ejected game is the developer's own code in their
 *     own project, and taking CS away from them there would be pure obstruction.
 *   - Input comes from the real InputBridge rather than the browser adapter,
 *     which is the better source here: it sees gamepads and touches no browser
 *     event could supply. Its pointer coordinates are converted to stage pixels
 *     on the way through, because Unity reports screen space from the bottom
 *     left and a game lays itself out from the top left. See hostinput.ts.
 *
 * What it keeps is the part a game depends on: the frame clock, the stage, and
 * the panel scaling that makes one logical pixel one CSS pixel.
 */

import { createRuntime, getCurrentRuntime, type ContainerRuntime } from "./runtime"
import { createHostInputBackend, IDLE_INPUT, NO_INPUT_WARNING } from "./hostinput"
import { createPressProbe } from "./over-ui"
import { createUnityCursorHost } from "./cursor-host"
import { setShareBrowser, type ShareBrowser } from "./share"
import { setInputBackend } from "onejs-unity/input"

// Type-level redeclaration only, so dynamic host globals typecheck;
// no runtime binding is created.
// eslint-disable-next-line no-shadow-restricted-names
declare const globalThis: any

/**
 * share() and copy() in an ejected cart: no share sheet, and Unity's own
 * clipboard, which is the system's in a desktop or phone player. Not in a
 * WebGL player, where Unity keeps it inside the canvas and the page's
 * clipboard never sees it, so a copy there answers "refused" rather than a
 * "copied" nobody can paste.
 */
export function unityClipboard(unity: any = globalThis.CS?.UnityEngine): ShareBrowser {
    let web = true
    try {
        web = unity?.GUIUtility === undefined || unity.Application.platform === unity.RuntimePlatform.WebGLPlayer
    } catch {
        // No answer is not a clipboard.
    }
    return {
        share: null,
        copy: web ? null : async (text: string) => { unity.GUIUtility.systemCopyBuffer = text },
    }
}

/** The standalone runtime, if mount() has started one. */
let standalone: ContainerRuntime | null = null

/** The root a game renders into: whatever OneJS gave this project. */
function hostRoot(): unknown {
    const root = globalThis.__root
    if (root === undefined || root === null) {
        throw new Error(
            "[oj] no __root: mount() needs a OneJS host. In a Unity project this is " +
            "provided by JSRunner or JSPad; outside one there is nothing to render into.",
        )
    }
    return root
}

/** Physical pixels per logical one, where the concept exists. */
function pixelRatio(): number {
    const dpr = globalThis.devicePixelRatio
    return typeof dpr === "number" && dpr > 0 ? dpr : 1
}

/**
 * The PanelSettings behind our own root.
 *
 * Same route the container uses, and for the same reason: it is exact, and the
 * generic lookups are generic methods the CS bridge cannot instantiate.
 */
function panelSettings(): any {
    try {
        return globalThis.__root?.panel?.panelSettings ?? null
    } catch {
        return null
    }
}

/**
 * Whether a Unity object from the bridge is really there.
 *
 * OneJS's bridge tests C# null by reference, so an unassigned field (Unity's
 * fake null, such as the targetTexture of a panel drawn to the Game view) or a
 * destroyed object reaches JS as a live proxy. Reading any property of it
 * throws in C#, and the bridge logs that as a red "[QuickJS Invoke Error]"
 * line before JS can catch it. Unity's own truth test, the bool operator,
 * answers without touching the object; OneJS's __csHelpers.callStatic reaches
 * it. Anything that did not come over the bridge (no __csHandle) is there.
 */
function present(obj: any): boolean {
    if (obj === null || obj === undefined) return false
    if (obj.__csHandle === undefined) return true
    return globalThis.__csHelpers?.callStatic("UnityEngine.Object", "op_Implicit", obj) === true
}

/**
 * The viewport in logical pixels, measured where the panel cannot mislead us.
 *
 * Normally that is the screen. A panel rendering into a RenderTexture (an
 * in-world screen, a capture) lays out across that texture instead, whatever
 * size the window is, so its stage is the texture's size, divided by the same
 * pixel ratio applyPixelRatio scales the panel by.
 */
function viewport(): { width: number; height: number } | undefined {
    try {
        const target = panelSettings()?.targetTexture
        if (present(target)) {
            const dpr = pixelRatio()
            const width = Math.round(target.width / dpr)
            const height = Math.round(target.height / dpr)
            if (width > 0 && height > 0) return { width, height }
        }
    } catch {
        // No readable target; the screen below is the next best measure.
    }
    try {
        const screen = globalThis.CS?.UnityEngine?.Screen
        const dpr = pixelRatio()
        const width = Math.round(screen.width / dpr)
        const height = Math.round(screen.height / dpr)
        if (width > 0 && height > 0) return { width, height }
    } catch {
        // Fall through to the panel's own measurement.
    }
    try {
        const style = globalThis.__root.resolvedStyle
        const width = Math.round(style.width)
        const height = Math.round(style.height)
        if (Number.isFinite(width) && width > 0) return { width, height }
    } catch {
        // Nothing measurable yet; the first resize will settle it.
    }
    return undefined
}

/** Scales the panel so one logical pixel is one CSS pixel. See mount() for the contract. */
function applyPixelRatio() {
    const settings = panelSettings()
    if (settings === null) return
    // ResolveScale returns 0 for a non-positive scale, which blanks the panel.
    const scale = pixelRatio()
    settings.scale = Number.isFinite(scale) && scale > 0 ? scale : 1
}

/**
 * Starts a runtime for a game running on its own.
 *
 * Idempotent: a second mount() in the same project joins the first rather than
 * replacing it, which is what a hot reload looks like from here.
 */
export function startStandalone(): ContainerRuntime {
    const existing = getCurrentRuntime()
    if (existing !== null && standalone !== null) return standalone

    const size = viewport()
    standalone = createRuntime({
        root: hostRoot(),
        version: "standalone",
        viewport: size && { ...size, pixelRatio: pixelRatio() },
        inputSource: "host",
        cursorHost: globalThis.document ? undefined : createUnityCursorHost(globalThis.CS?.UnityEngine),
    })
    applyPixelRatio()

    /**
     * The real bridge, with its pointer coordinates converted.
     *
     * Installed after createRuntime rather than inside it, because the wrapper
     * needs a stage to convert against and the stage is what createRuntime
     * produces. The stage is read fresh on every call, so a window resize is
     * picked up without reinstalling anything.
     *
     * A project without the Input System has no bridge to wrap. Its game
     * gets input that reports nothing, and one warning saying why, rather
     * than a "Type not found" error on every frame that reads input.
     */
    const hostInput = createHostInputBackend({
        stage: () => standalone!.oj.stage,
        pixelRatio,
        overUI: createPressProbe(hostRoot()),
    })
    if (hostInput !== null) setInputBackend(hostInput)
    else {
        console.warn(NO_INPUT_WARNING)
        setInputBackend(IDLE_INPUT)
    }
    setShareBrowser(unityClipboard())

    let last = { width: size?.width ?? 0, height: size?.height ?? 0, dpr: pixelRatio() }
    // null rather than 0 for "no frame yet": a timestamp of exactly 0 is a
    // legitimate first frame, and treating it as the sentinel makes the second
    // frame fall back to a synthetic delta too.
    let previous: number | null = null
    const tick = (now: number) => {
        globalThis.requestAnimationFrame(tick)
        if (standalone === null) return
        const realDt = previous === null ? 1 / 60 : (now - previous) / 1000
        const dt = Math.min(0.1, realDt)
        previous = now

        // Polled rather than driven by an event: nothing here can see a Unity
        // window resize or a window moving between displays of different
        // density, and a stage that only updates on request is usually wrong.
        const current = viewport()
        const dpr = pixelRatio()
        if (current !== undefined &&
            (current.width !== last.width || current.height !== last.height || dpr !== last.dpr)) {
            if (dpr !== last.dpr) applyPixelRatio()
            last = { width: current.width, height: current.height, dpr }
            standalone.setViewport(current.width, current.height, dpr)
        }

        standalone.beginFrame(dt, realDt)
    }
    globalThis.requestAnimationFrame(tick)

    // Hot reload tears the context down; without this the next load starts with
    // the previous run's frame callbacks still registered.
    globalThis.__onTeardown?.(() => {
        standalone?.dispose()
        standalone = null
        setShareBrowser(null)
    })

    return standalone
}
