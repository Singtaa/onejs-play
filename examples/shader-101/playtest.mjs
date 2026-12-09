// Shader 101, played the way a learner plays it: `npx ojplay test playtest.mjs`.
//
// The card has to ask for the edit, and once mandelbulb.sl says power = 5 and
// the cart is rebuilt (what a save in the editor does), it has to say what
// the edit did. The file is put back however the run ends.
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

export const window = [1280, 720]

const SHADER = fileURLToPath(new URL("./mandelbulb.sl", import.meta.url))
const FROM = "uniform float power = 8;", TO = "uniform float power = 5;"

export default async function (cart) {
    const says = async (start) => (await cart.read()).some((t) => t.startsWith(start))
    await cart.until(() => says("This fractal is one shader"), { what: "the card to ask for the edit" })
    if (await says("A new shape")) throw new Error("the card says the edit is done before any edit")
    if (await says("Next:")) throw new Error("the card offers the next lesson before any edit")
    await cart.wait(1500)
    await cart.shot(".oj/before.png")

    const original = readFileSync(SHADER, "utf8")
    if (original.split(FROM).length !== 2) throw new Error(`mandelbulb.sl should hold "${FROM}" once`)
    try {
        writeFileSync(SHADER, original.replace(FROM, TO))
        await cart.reload()
        await cart.until(() => says("A new shape"), { what: "the card to say what the edit did" })
        await cart.until(() => says("Next: Neural Net 101"), { what: "the card to link to Neural Net 101" })
        await cart.wait(1500)
        await cart.shot(".oj/after.png")
    } finally {
        writeFileSync(SHADER, original)
    }
}
