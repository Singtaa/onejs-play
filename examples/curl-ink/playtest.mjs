// Curl Ink, driven the way a visitor plays it: `npx ojplay test playtest.mjs`.
//
// The ink has to move by itself; with the flow, the pour and the fade all
// turned to nothing it has to hold still (so the next check is not reading
// noise); and a drag through the middle then has to stir the middle while a
// far corner stays as it was. Pictures are screenshots read back here.

import fs from "node:fs"
import path from "node:path"
import zlib from "node:zlib"

const SLIDERS = `(() => {
    const out = []
    const walk = (e) => {
        if (String(e.GetType().Name) === "Slider") { const b = e.worldBound; out.push({ x: b.x, y: b.center.y, w: b.width }) }
        const n = e.hierarchy.childCount
        for (let i = 0; i < n; i++) walk(e.hierarchy.ElementAt(i))
    }
    walk(__root)
    return JSON.stringify(out)
})()`

export const window = [1280, 720]

/** An 8-bit RGB or RGBA PNG, any row filter, as RGB bytes. */
export function decodePng(bytes) {
    if (bytes.readUInt32BE(0) !== 0x89504e47) throw new Error("not a PNG")
    let at = 8, width = 0, height = 0, channels = 0
    const data = []
    while (at < bytes.length) {
        const n = bytes.readUInt32BE(at), type = bytes.toString("latin1", at + 4, at + 8)
        const body = bytes.subarray(at + 8, at + 8 + n)
        if (type === "IHDR") {
            width = body.readUInt32BE(0)
            height = body.readUInt32BE(4)
            if (body[8] !== 8 || (body[9] !== 2 && body[9] !== 6) || body[12] !== 0) throw new Error("only 8-bit RGB or RGBA, not interlaced, is read here")
            channels = body[9] === 6 ? 4 : 3
        }
        if (type === "IDAT") data.push(body)
        at += 12 + n
    }
    const raw = zlib.inflateSync(Buffer.concat(data))
    const stride = width * channels
    const rows = new Uint8Array(height * stride)
    for (let y = 0; y < height; y++) {
        const filter = raw[y * (stride + 1)]
        const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
        const row = rows.subarray(y * stride, (y + 1) * stride)
        const up = y > 0 ? rows.subarray((y - 1) * stride, y * stride) : new Uint8Array(stride)
        for (let i = 0; i < stride; i++) {
            const a = i >= channels ? row[i - channels] : 0
            const b = up[i]
            const c = i >= channels ? up[i - channels] : 0
            let p = 0
            if (filter === 1) p = a
            else if (filter === 2) p = b
            else if (filter === 3) p = (a + b) >> 1
            else if (filter === 4) {
                const e = a + b - c, pa = Math.abs(e - a), pb = Math.abs(e - b), pc = Math.abs(e - c)
                p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c
            } else if (filter !== 0) throw new Error(`row ${y} uses unknown filter ${filter}`)
            row[i] = (src[i] + p) & 255
        }
    }
    const rgb = new Uint8Array(width * height * 3)
    for (let i = 0; i < width * height; i++) for (let k = 0; k < 3; k++) rgb[i * 3 + k] = rows[i * channels + k]
    return { width, height, rgb }
}

/** Mean difference per channel, 0 to 255, between two pictures over a box given in fractions of the picture. */
export function difference(a, b, [x0, y0, x1, y1] = [0, 0, 1, 1]) {
    if (a.width !== b.width || a.height !== b.height) throw new Error("pictures differ in size")
    let sum = 0, n = 0
    for (let y = Math.floor(y0 * a.height); y < Math.floor(y1 * a.height); y++) {
        for (let x = Math.floor(x0 * a.width); x < Math.floor(x1 * a.width); x++) {
            const i = (y * a.width + x) * 3
            sum += Math.abs(a.rgb[i] - b.rgb[i]) + Math.abs(a.rgb[i + 1] - b.rgb[i + 1]) + Math.abs(a.rgb[i + 2] - b.rgb[i + 2])
            n += 3
        }
    }
    return sum / n
}

/** How far one picture strays from its own mean colour: a picture of one colour reads 0. */
export function spread(p, box = [0, 0, 1, 1]) {
    const flat = { width: p.width, height: p.height, rgb: new Uint8Array(p.rgb.length) }
    const mean = [0, 0, 0]
    for (let i = 0; i < p.rgb.length; i++) mean[i % 3] += p.rgb[i] / (p.rgb.length / 3)
    for (let i = 0; i < p.rgb.length; i++) flat.rgb[i] = Math.round(mean[i % 3])
    return difference(p, flat, box)
}

// The picture between the title and the panel, the middle the drag goes through, and a far corner.
const PICTURE = [0, 0.25, 1, 0.85]
const MIDDLE = [0.35, 0.4, 0.65, 0.6]
const CORNER = [0.02, 0.25, 0.15, 0.4]

export default async function (cart) {
    let shots = 0
    const picture = async () => {
        const file = path.join(".oj", `curl-ink-${shots++}.png`)
        await cart.shot(file)
        return decodePng(fs.readFileSync(path.resolve(file)))
    }

    // Without a GPU a frame can take a third of a second, so waits are long.
    await cart.until(async () => (await cart.read()).includes("Curl Ink"), { what: "the title", timeoutMs: 45000 })
    await cart.wait(1500)

    // The ink moves by itself, and it is a picture rather than one colour.
    const a = await picture()
    if (spread(a, PICTURE) < 12) throw new Error(`the picture is nearly one colour (spread ${spread(a, PICTURE).toFixed(1)})`)
    await cart.until(async () => difference(a, await picture(), PICTURE) > 4, { what: "the ink to move by itself", timeoutMs: 30000 })

    // Flow, pour and fade to nothing, each read back from its dial.
    const sliders = JSON.parse(await cart.eval(SLIDERS))
    if (sliders.length !== 4) throw new Error(`expected 4 sliders, found ${sliders.length}`)
    const stops = [
        { name: "flow", index: 0, at: 1 / 3 },
        { name: "ink", index: 2, at: 1 / 2 },
        { name: "fade", index: 3, at: 0.2 },
    ]
    for (const s of stops) {
        const b = sliders[s.index]
        await cart.drag(b.x + b.w * s.at, b.y, b.x - 40, b.y)
    }
    await cart.until(async () => (await cart.read()).filter((t) => t === "0.00").length >= 3, { what: "flow, ink and fade to read 0.00" })
    await cart.wait(1000)

    // Still now: two pictures a second apart agree, so a difference after the drag is the drag's.
    const still = await picture()
    await cart.wait(1000)
    const stillLater = await picture()
    const drift = difference(still, stillLater, PICTURE)
    if (drift > 0.1) throw new Error(`with flow, ink and fade at 0 the ink still drifts (${drift.toFixed(2)})`)

    // A drag through the middle stirs the middle and leaves the corner.
    const [w, h] = window
    await cart.drag(w * 0.38, h * 0.5, w * 0.62, h * 0.5)
    await cart.drag(w * 0.62, h * 0.45, w * 0.38, h * 0.55)
    await cart.wait(500)
    const stirred = await picture()
    const middle = difference(still, stirred, MIDDLE)
    const corner = difference(still, stirred, CORNER)
    console.log(`drift while still ${drift.toFixed(2)}, middle after the drag ${middle.toFixed(2)}, corner ${corner.toFixed(2)}`)
    if (middle < 3) throw new Error(`a drag through the middle barely changed it (${middle.toFixed(2)})`)
    if (corner > 0.1) throw new Error(`a drag through the middle changed the far corner (${corner.toFixed(2)})`)
    await cart.shot(".oj/curl-ink.png")
}
