// Mandelbulb, driven the way a visitor plays it: `npx ojplay test playtest.mjs`.
//
// Each slider has to move the value it names, a swatch has to become the
// chosen one, and the breathe pill has to turn off. `ojplay test` then checks,
// as it does for every cart, that each row's controls line up and leave room.

// Every slider's track, top to bottom.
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

// The colour swatches (26 px rounds) and whether each wears the white ring.
const SWATCHES = `(() => {
    const out = []
    const walk = (e) => {
        const b = e.worldBound
        if (String(e.GetType().Name) === "VisualElement" && Math.round(b.width) === 26 && Math.round(b.height) === 26) {
            out.push({ x: b.center.x, y: b.center.y, ring: e.resolvedStyle.borderTopColor.a > 0.5 })
        }
        const n = e.hierarchy.childCount
        for (let i = 0; i < n; i++) walk(e.hierarchy.ElementAt(i))
    }
    walk(__root)
    return JSON.stringify(out)
})()`

// Whether the breathe pill is lit: its background is opaque while on.
const PILL_ON = `(() => {
    const find = (e) => {
        const kind = String(e.GetType().Name)
        if ((kind === "Label" || kind === "TextElement") && e.text === "breathe") return e.parent
        const n = e.hierarchy.childCount
        for (let i = 0; i < n; i++) { const f = find(e.hierarchy.ElementAt(i)); if (f) return f }
        return null
    }
    return String(find(__root).resolvedStyle.backgroundColor.a > 0.5)
})()`

export const window = [1280, 720]

export default async function (cart) {
    const read = async () => await cart.read()
    const has = async (text) => (await read()).includes(text)

    const sliders = JSON.parse(await cart.eval(SLIDERS))
    if (sliders.length !== 3) throw new Error(`expected 3 sliders, found ${sliders.length}`)
    const [power, detail, glow] = sliders

    if (!(await has("8.0"))) throw new Error("power does not start at 8.0")
    await cart.drag(power.x + power.w * 6 / 14, power.y, power.x + power.w + 40, power.y)
    await cart.until(() => has("16.0"), { what: "power to read 16.0" })

    await cart.drag(detail.x + detail.w * 0.6, detail.y, detail.x - 40, detail.y)
    await cart.until(async () => (await read()).includes("2"), { what: "detail to read 2" })

    await cart.drag(glow.x + glow.w * 0.45, glow.y, glow.x - 40, glow.y)
    await cart.until(() => has("0.00"), { what: "glow to read 0.00" })

    const swatches = JSON.parse(await cart.eval(SWATCHES))
    if (swatches.length !== 4) throw new Error(`expected 4 swatches, found ${swatches.length}`)
    if (!swatches[0].ring || swatches.filter((s) => s.ring).length !== 1) throw new Error("the first swatch should start chosen, alone")
    await cart.click(swatches[2].x, swatches[2].y)
    await cart.until(async () => JSON.parse(await cart.eval(SWATCHES))[2].ring, { what: "the third swatch to take the ring" })

    const pill = await cart.find("breathe")
    if (!pill) throw new Error("no breathe pill")
    if ((await cart.eval(PILL_ON)) !== "true") throw new Error("breathe should start on")
    await cart.click(pill.x + pill.width / 2, pill.y + pill.height / 2)
    await cart.until(async () => (await cart.eval(PILL_ON)) === "false", { what: "breathe to turn off" })

    const fps = (await read()).find((t) => t.endsWith("pixels a point"))
    if (!fps) throw new Error("no frame rate readout")
    await cart.shot(".oj/mandelbulb.png")
}
