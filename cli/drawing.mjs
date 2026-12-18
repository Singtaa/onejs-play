/**
 * Whether a headless run really drew (#17). A Windows run from session 0 lost
 * its GPU and wrote 168 fully transparent stills in one night, each one
 * reported as "passed, errors 0": nothing in the page fails when WebGL stops
 * drawing. So a run reads the renderer Chrome hands WebGL at its start and
 * again at its end, hears every lost context, and looks at every screenshot.
 */
import zlib from "node:zlib"

/**
 * Renderers that are a CPU standing in for a GPU. Microsoft Basic Render
 * Driver is WARP, Windows' own fallback once a device is lost.
 */
const SOFTWARE = /swiftshader|llvmpipe|softpipe|microsoft basic render/i

/** Whether a WebGL renderer string names software drawing. */
export function softwareRenderer(name) {
    return typeof name === "string" && SOFTWARE.test(name)
}

/**
 * Put in the page before it loads: every GPU context the page loses, as
 * { at, what }, `at` in ms since the page began. The container draws with
 * WebGPU where there is a GPU and WebGL 2 where there is not, so both are
 * heard: a WebGL context's loss captured on window (a game that stops the
 * event at its canvas is still heard), and a WebGPU device's through every
 * device the page asks for. A device the page destroyed itself is not a loss.
 */
export const WATCH_DRAWING = `globalThis.__ojContextLost = [];
addEventListener("webglcontextlost", function () { __ojContextLost.push({ at: Math.round(performance.now()), what: "WebGL context" }) }, true);
if (globalThis.GPUAdapter) {
    const requestDevice = GPUAdapter.prototype.requestDevice
    GPUAdapter.prototype.requestDevice = function () {
        return requestDevice.apply(this, arguments).then(function (device) {
            device.lost.then(function (info) {
                if (info.reason !== "destroyed") __ojContextLost.push({ at: Math.round(performance.now()), what: "WebGPU device (" + (info.message || info.reason) + ")" })
            })
            return device
        })
    }
}`

/**
 * Evaluated in the page: the unmasked renderer a new WebGL context gets, or
 * null when the page can make none. A new context and not the game's, so the
 * question never touches what the game draws with.
 */
export const READ_RENDERER = `(() => {
    const canvas = document.createElement("canvas")
    const gl = canvas.getContext("webgl2") || canvas.getContext("webgl")
    if (!gl) return null
    const info = gl.getExtension("WEBGL_debug_renderer_info")
    return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER))
})()`

/**
 * Whether a PNG is blank: it has alpha and every pixel is transparent black,
 * which is what a page draws once its WebGL context is gone. An opaque black
 * frame is not blank (a game may well show one), and a PNG this cannot read
 * (interlaced, a palette, a depth other than 8) is not called blank.
 */
export function blankPng(png) {
    const buffer = Buffer.from(png)
    if (buffer.length < 33 || buffer.toString("latin1", 1, 4) !== "PNG") return false
    let width = 0, height = 0, channels = 0
    const data = []
    for (let at = 8; at + 8 <= buffer.length;) {
        const length = buffer.readUInt32BE(at)
        const type = buffer.toString("latin1", at + 4, at + 8)
        const body = buffer.subarray(at + 8, at + 8 + length)
        if (type === "IHDR") {
            width = body.readUInt32BE(0)
            height = body.readUInt32BE(4)
            const depth = body[8], colour = body[9], interlace = body[12]
            channels = colour === 6 ? 4 : colour === 4 ? 2 : 0
            if (depth !== 8 || interlace !== 0 || channels === 0) return false
        } else if (type === "IDAT") data.push(body)
        else if (type === "IEND") break
        at += 12 + length
    }
    if (width === 0 || height === 0 || data.length === 0) return false
    let pixels
    try {
        pixels = zlib.inflateSync(Buffer.concat(data))
    } catch {
        return false
    }
    // Each row is a filter byte, then its pixels. Every filter turns a row of
    // zeros into zeros, so the bytes are read as they are, the filter skipped.
    const row = 1 + width * channels
    if (pixels.length < row * height) return false
    for (let y = 0; y < height; y++) {
        const start = y * row + 1
        for (let i = start; i < start + width * channels; i++) if (pixels[i] !== 0) return false
    }
    return true
}

/**
 * What says the run did not draw, as lines, or none. `before` and `after` are
 * the renderer at the start and at the end (null: the page made no WebGL
 * context), `lost` the contexts lost, as { at, what }, `gpu` whether the run was asked
 * to draw on the GPU, which is when a software renderer is a failure.
 */
export function drawingProblems({ before, after, lost = [], gpu = false }) {
    const problems = []
    if (gpu && before === null) problems.push("the page could make no WebGL context at the start, so nothing it showed was drawn")
    else if (gpu && softwareRenderer(before)) problems.push(`asked to draw on the GPU, but WebGL drew on ${before}`)
    // A context the page can no longer make at all is a change too: to none.
    if (after !== undefined && after !== before) problems.push(`WebGL's renderer changed during the run, from ${before ?? "none"} to ${after ?? "none"}`)
    if (lost.length > 0) problems.push(`the page lost its ${lost[0].what} at ${(lost[0].at / 1000).toFixed(1)} s${lost.length > 1 ? ` and ${lost.length - 1} more since` : ""}, so what it showed after that was not drawn`)
    return problems
}
