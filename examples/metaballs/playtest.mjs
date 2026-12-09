// Metaballs, driven the way a visitor plays it: `npx ojplay test playtest.mjs`.
//
// The grid and the ball count have to change the mesh itself, which the
// triangle count under the panel reports; melt and speed have to move their
// values, and facets has to light up.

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

const PILL_ON = `(() => {
    const find = (e) => {
        const kind = String(e.GetType().Name)
        if ((kind === "Label" || kind === "TextElement") && e.text === "facets") return e.parent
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
    const triangles = async () => {
        const line = (await read()).find((t) => t.endsWith("fps") && t.includes("triangles"))
        if (!line) throw new Error("no triangle readout")
        return Number(line.split(" ")[0].replace(/,/g, ""))
    }

    const sliders = JSON.parse(await cart.eval(SLIDERS))
    if (sliders.length !== 4) throw new Error(`expected 4 sliders, found ${sliders.length}`)
    const [balls, melt, grid, speed] = sliders

    await cart.until(async () => (await triangles()) > 1000, { what: "a mesh of more than 1,000 triangles" })

    // Speed to 0 first, so the mesh only changes when a control changes it.
    await cart.drag(speed.x + speed.w * 0.4, speed.y, speed.x - 40, speed.y)
    await cart.until(() => has("0.00"), { what: "speed to read 0.00" })
    await cart.wait(300)

    const coarse = await triangles()
    await cart.drag(grid.x + grid.w * 28 / 52, grid.y, grid.x + grid.w + 40, grid.y)
    await cart.until(() => has("64"), { what: "grid to read 64" })
    await cart.until(async () => (await triangles()) > coarse * 1.8, { what: `a finer grid to make more than ${Math.round(coarse * 1.8)} triangles` })

    const many = await triangles()
    await cart.drag(balls.x + balls.w * 7 / 15, balls.y, balls.x - 40, balls.y)
    await cart.until(async () => (await triangles()) < many / 3, { what: "one ball to need fewer triangles than eight" })

    // Melting further grows the one ball, so it needs more triangles.
    const solid = await triangles()
    await cart.drag(melt.x + melt.w * 0.5 / 1.5, melt.y, melt.x + melt.w + 40, melt.y)
    await cart.until(() => has("2.00"), { what: "melt to read 2.00" })
    await cart.until(async () => (await triangles()) > solid * 1.5, { what: "a melted ball to need more triangles" })

    const pill = await cart.find("facets")
    if (!pill) throw new Error("no facets pill")
    if ((await cart.eval(PILL_ON)) !== "false") throw new Error("facets should start off")
    await cart.click(pill.x + pill.width / 2, pill.y + pill.height / 2)
    await cart.until(async () => (await cart.eval(PILL_ON)) === "true", { what: "facets to turn on" })
    await cart.shot(".oj/metaballs.png")
}
