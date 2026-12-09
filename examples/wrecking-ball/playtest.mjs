// Wrecking Ball, watched the way a visitor first sees it: `npx ojplay test playtest.mjs`.
//
// The readout counts bricks away from where they were laid, measured from the
// bodies (or, while rewinding, from the frame played back), so it is the
// physics that has to knock the wall down and the snapshot that has to put
// every brick back, not a clock.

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

// Without a GPU a frame can take a third of a second; the cycle runs on
// seconds, not frames, so the waits are about a cycle and a half.
const CYCLE = 30000
const KNOCKED = 30

export default async function (cart) {
    const state = async () => {
        const line = (await cart.read()).find((t) => t.includes("bricks loose"))
        if (!line) throw new Error("no bricks loose readout")
        const m = line.match(/(\d+) of (\d+) bricks loose(, rewinding)?/)
        return { loose: Number(m[1]), bricks: Number(m[2]), rewinding: Boolean(m[3]) }
    }

    await cart.until(async () => (await state()).bricks > 0, { what: "the wall laid", timeoutMs: CYCLE })
    const first = await state()
    if (first.bricks !== 12 * 5 + 13 * 5) throw new Error(`expected a wall of 125 bricks, read ${first.bricks}`)

    // The swing knocks a good part of the wall loose on its own.
    await cart.until(async () => (await state()).loose >= KNOCKED, { what: `${KNOCKED} bricks knocked loose`, timeoutMs: CYCLE })
    await cart.until(async () => (await state()).rewinding, { what: "the rewind to start", timeoutMs: CYCLE })

    // Through the rewind and the rest after it, every brick comes home, and
    // the next swing knocks them loose again.
    let least = Infinity
    await cart.until(async () => {
        const s = await state()
        if (!s.rewinding) least = Math.min(least, s.loose)
        return least === 0 && s.loose >= KNOCKED
    }, { what: "every brick back, then the next swing", timeoutMs: CYCLE })

    // More courses: a taller wall, laid again whole.
    const sliders = JSON.parse(await cart.eval(SLIDERS))
    if (sliders.length !== 4) throw new Error(`expected 4 sliders, found ${sliders.length}`)
    const rows = sliders[3]
    await cart.drag(rows.x + rows.w * (7 / 13), rows.y, rows.x + rows.w + 40, rows.y, 30)
    await cart.until(async () => (await state()).bricks === 12 * 8 + 13 * 8, { what: "16 courses, 200 bricks", timeoutMs: 10000 })
    await cart.until(async () => (await state()).loose >= KNOCKED, { what: "the taller wall knocked loose", timeoutMs: CYCLE })
}
