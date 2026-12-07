import fs from "node:fs"
import path from "node:path"

export const window = [1280, 720]
const gains = [1, 1.3, 1.6]

export function check(readings) {
    if (readings.length !== gains.length) throw new Error("brightness: missing a gain reading")
    const names = ["dark", "light"]
    for (const { gain, models } of readings) {
        for (const name of names) {
            const base = readings[0].models[name]
            const current = models[name]
            if (!(base.pixels > 10000 && base.linearContrast > 0.004 && base.linearMean > 0.01)) {
                throw new Error(`brightness: ${name} model is missing or has too little baseline contrast`)
            }
            if (Math.abs(current.pixels / base.pixels - 1) > 0.01) {
                throw new Error(`brightness: ${name} silhouette changed at gain ${gain}`)
            }
            for (const field of ["linearMean", "linearContrast"]) {
                const ratio = current[field] / base[field]
                if (!(Math.abs(ratio - gain) < 0.1)) {
                    throw new Error(`brightness: ${name} ${field} ratio ${ratio.toFixed(3)}, expected ${gain}`)
                }
            }
        }
        if (!(models.dark.mean < models.light.mean)) throw new Error(`brightness: dark model overtook the light model at gain ${gain}`)
    }
}

// Decode the actual screenshot in Chrome and measure only interior object
// pixels. The magenta background is an exact matte; a two-pixel margin drops
// samples blended with it by antialiasing. x divides the two silhouettes.
async function measure(game, data) {
    return JSON.parse(await game.eval(`(async () => {
        const img = new Image()
        img.src = "data:image/png;base64,${data}"
        await img.decode()
        const c = document.createElement("canvas")
        const w = c.width = img.width, h = c.height = img.height
        const g = c.getContext("2d", { willReadFrequently: true })
        g.drawImage(img, 0, 0)
        const pixels = g.getImageData(0, 0, w, h).data
        const matte = (i) => pixels[i * 4] > 235 && pixels[i * 4 + 1] < 20 && pixels[i * 4 + 2] > 235
        if (!matte(0)) throw new Error("magenta scene background is missing")
        const linear = Array.from({ length: 256 }, (_, n) => {
            const s = n / 255
            return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
        })
        const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b
        const read = (x0, x1) => {
            const levels = [], luminances = []
            for (let y = 2; y < h - 2; y++) {
                for (let x = x0 + 2; x < x1 - 2; x++) {
                    const i = y * w + x
                    if (matte(i) || matte(i - 2) || matte(i + 2) || matte(i - 2 * w) || matte(i + 2 * w)) continue
                    const [r, g, b] = pixels.subarray(i * 4, i * 4 + 3)
                    levels.push(luma(r, g, b))
                    luminances.push(luma(linear[r], linear[g], linear[b]))
                }
            }
            const mean = (values) => values.reduce((sum, v) => sum + v, 0) / values.length
            const contrast = (values) => {
                values.sort((a, b) => a - b)
                return values[Math.floor(values.length * 0.9)] - values[Math.floor(values.length * 0.1)]
            }
            return { pixels: levels.length, mean: mean(levels), contrast: contrast(levels),
                linearMean: mean(luminances), linearContrast: contrast(luminances) }
        }
        const middle = Math.floor(w / 2)
        const left = read(0, middle), right = read(middle, w)
        return JSON.stringify({ width: w, height: h, dark: left, light: right })
    })()`))
}

export default async function (game) {
    await game.until(async () => (await game.eval("typeof globalThis.actorBrightnessProof")) === "function", {
        what: "the brightness proof cart", timeoutMs: 30000,
    })
    const out = process.env.OJ_BRIGHTNESS_SHOTS
    if (out) fs.mkdirSync(out, { recursive: true })
    const readings = []
    for (const gain of gains) {
        if (!(await game.eval(`globalThis.actorBrightnessProof(${gain})`))) throw new Error(`gain ${gain} did not set`)
        await game.wait(500)
        const { data } = await game.browser.send("Page.captureScreenshot", { format: "png" })
        const models = await measure(game, data)
        if (models.width !== window[0] || models.height !== window[1]) throw new Error("wrong screenshot size")
        if (out) fs.writeFileSync(path.join(out, `gain-${gain.toFixed(1)}.png`), Buffer.from(data, "base64"))
        readings.push({ gain, models })
    }
    console.log("BRIGHTNESS " + JSON.stringify(readings))
    if (out) fs.writeFileSync(path.join(out, "luma.json"), JSON.stringify(readings, null, 4) + "\n")
    check(readings)
}
