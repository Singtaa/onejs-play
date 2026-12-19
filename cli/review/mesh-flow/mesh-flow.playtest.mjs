export const window = [640, 360]

// Compare the warm and cool rings independently, including a control with the clock held.
async function capture(game) {
    const { data } = await game.browser.send("Page.captureScreenshot", { format: "png" })
    return JSON.parse(await game.eval(`(async () => {
        const img = new Image()
        img.src = "data:image/png;base64,${data}"
        await img.decode()
        const canvas = document.createElement("canvas")
        canvas.width = 160
        canvas.height = 90
        const ctx = canvas.getContext("2d", { willReadFrequently: true })
        ctx.drawImage(img, 0, 0, 160, 90)
        // The camera faces negative Z. Fire is on the right, ice on the left.
        const channel = (x, c) => Array.from(ctx.getImageData(x, 0, 80, 90).data).filter((_, i) => i % 4 === c)
        return JSON.stringify([channel(80, 0), channel(0, 2)])
    })()`))
}

export default async function check(game) {
    await game.until(async () => await game.eval("typeof globalThis.pauseRings") === "function", { what: "the rings" })
    const pause = async on => {
        await game.eval(`globalThis.pauseRings(${on})`)
        await game.wait(350)
    }
    await pause(true)
    const first = await capture(game)
    await game.wait(250)
    const still = await capture(game)
    await pause(false)
    await pause(true)
    const later = await capture(game)
    for (const [side, blend] of ["add", "premultiplied"].entries()) {
        const changed = image => first[side].filter((v, i) => Math.abs(v - image[side][i]) > 20).length
        const held = changed(still), moved = changed(later)
        console.log(`${blend} changed pixels of 7200, paused ${held}, playing ${moved}`)
        if (held > 5 || moved < 50) throw new Error(`${blend} detail should move only while playing`)
    }
}
