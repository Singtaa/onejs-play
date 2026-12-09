// Cornell Box, driven the way a visitor plays it: `npx ojplay test playtest.mjs`.
//
// The picture has to keep refining while nothing changes, and every slider has
// to move its value and start the picture again, which the sample count under
// the panel reports.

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

export default async function (cart) {
    const read = async () => await cart.read()
    const samples = async () => {
        const line = (await read()).find((t) => t.includes("samples a pixel"))
        if (!line) throw new Error("no sample readout")
        return Number(line.split(" ")[0].replace(/,/g, ""))
    }

    // Without a GPU (CI's browsers) a frame can take a third of a second, so
    // the waits for the picture to refine are long and the counts small.
    const REFINED = 60
    const refined = (what) => cart.until(async () => (await samples()) >= REFINED, { what, timeoutMs: 45000 })
    await refined(`${REFINED} samples a pixel`)

    const sliders = JSON.parse(await cart.eval(SLIDERS))
    if (sliders.length !== 5) throw new Error(`expected 5 sliders, found ${sliders.length}`)
    // Each slider, from where it starts to past its far end, and what it then reads.
    const moves = [
        { name: "light", at: (0.6 - 0.2) / 1.4, to: 1, reads: "1.60" },
        { name: "warmth", at: 0.5, to: 0, reads: "0.00" },
        { name: "glass", at: 0.5 / 1.4, to: 1, reads: "2.40" },
        { name: "metal", at: 0.15, to: 1, reads: "1.00" },
        { name: "bounces", at: 4 / 9, to: 0, reads: "1" },
    ]
    for (let i = 0; i < moves.length; i++) {
        const m = moves[i]
        const s = sliders[i]
        await refined(`the picture to refine before ${m.name}`)
        const before = await samples()
        const end = m.to === 1 ? s.x + s.w + 40 : s.x - 40
        await cart.drag(s.x + s.w * m.at, s.y, end, s.y)
        // First, while a fast GPU has had little time to count back up.
        await cart.until(async () => (await samples()) < before, { what: `${m.name} to start the picture again (from ${before} samples)` })
        await cart.until(async () => (await read()).includes(m.reads), { what: `${m.name} to read ${m.reads}` })
    }
    await refined("the picture to refine after the last change")
    await cart.shot(".oj/cornell-box.png")
}
