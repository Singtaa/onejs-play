// Physics 101, played the way a learner plays it: `npx ojplay test playtest.mjs`.
//
// The card has to ask for the edit, and once chain.ts says 15 and the cart is
// rebuilt (what a save in the editor does), it has to say what the edit did.
// The file is put back however the run ends.
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

export const window = [1280, 720]

const CHAIN = fileURLToPath(new URL("./chain.ts", import.meta.url))
const FROM = "export const length = 7.5", TO = "export const length = 15"

export default async function (cart) {
    const says = async (start) => (await cart.read()).some((t) => t.startsWith(start))
    await cart.until(() => says("Every brick is a rigid body"), { what: "the card to ask for the edit" })
    if (await says("Twice the chain")) throw new Error("the card says the edit is done before any edit")
    await cart.wait(1800)
    await cart.shot(".oj/before.png")

    const original = readFileSync(CHAIN, "utf8")
    if (original.split(FROM).length !== 2) throw new Error(`chain.ts should hold "${FROM}" once`)
    try {
        writeFileSync(CHAIN, original.replace(FROM, TO))
        await cart.reload()
        await cart.until(() => says("Twice the chain"), { what: "the card to say what the edit did" })
        await cart.wait(2500)
        await cart.shot(".oj/after.png")
    } finally {
        writeFileSync(CHAIN, original)
    }
}
