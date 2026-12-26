// Half a second, half a second nobody films, a key held for a tenth, and half a second more.
export const window = [416, 240]
export default async function (cart) {
    await cart.until(async () => (await cart.frame()) > 2, { what: "the cart's first frames" })
    await cart.wait(500)
    await cart.cut(() => cart.wait(500))
    await cart.press("Space", 100)
    await cart.wait(500)
}
