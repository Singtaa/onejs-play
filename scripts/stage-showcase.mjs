// Puts the showcase carts, and the 101 lessons made from two of them, on
// play-staging as @learn, unlisted, with the game
// page on and the cart's cover uploaded, and only there. Production and Home
// go through oj-play, never this script.
//
//     node scripts/stage-showcase.mjs                 every showcase cart
//     node scripts/stage-showcase.mjs curl-ink        just that one
//
// Reads @learn's staging token from ~/.config/onejs/staging/learn-token.
// showcase-staging.json keeps each cart's sid and its cover's hash, so a
// second run updates rather than makes, and uploads a cover only when the
// picture changed. Copied from oj-edu's tumble stage.mjs.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

const SHOWCASE = ["mandelbulb", "metaballs", "cornell-box", "wrecking-ball", "curl-ink", "shader-101", "physics-101"]
const stage = "https://play-staging.onejs.com"
const examples = join(import.meta.dirname, "..", "examples")
const token = readFileSync(join(homedir(), ".config/onejs/staging/learn-token"), "utf8").trim()
const inventoryPath = join(import.meta.dirname, "showcase-staging.json")
const inventory = existsSync(inventoryPath) ? JSON.parse(readFileSync(inventoryPath, "utf8")) : {}
const save = () => writeFileSync(inventoryPath, JSON.stringify(inventory, null, 4) + "\n")

async function api(path, method = "GET", body) {
    for (let attempt = 0; ; attempt++) {
        const response = await fetch(stage + path, {
            method, redirect: "error",
            headers: { authorization: "Bearer " + token, "content-type": "application/json" },
            body: body && JSON.stringify(body),
        })
        // Staging limits how fast one account writes; wait and try again.
        if (response.status === 429 && attempt < 8) {
            await new Promise(resolve => setTimeout(resolve, 15000 * (attempt + 1)))
            continue
        }
        const result = await response.json()
        assert.ok(response.ok, `${method} ${path}: ${response.status} ${result.error ?? ""}`)
        return result
    }
}

/** What a visitor edits: the source, without the tests, the playtest or the cover, which goes up as an asset. */
function cartFiles(slug) {
    const dir = join(examples, slug)
    return readdirSync(dir)
        .filter(name => /\.(tsx?|sl|json)$/.test(name) && !name.endsWith(".test.ts"))
        .map(name => ({ name, text: readFileSync(join(dir, name), "utf8") }))
        .sort((a, b) => a.name.localeCompare(b.name))
}

const asked = process.argv.slice(2)
for (const slug of asked.length > 0 ? asked : SHOWCASE) {
    assert.ok(SHOWCASE.includes(slug), slug + " is not a showcase cart")
    const files = cartFiles(slug)
    const manifest = JSON.parse(files.find(file => file.name === "oj.json").text)
    const path = "/@learn/" + slug
    if (!inventory[path]) {
        assert.equal((await fetch(stage + path, { redirect: "manual" })).status, 404, path + " exists but is not in showcase-staging.json")
        const created = await api("/api/games", "POST", { name: manifest.name, visibility: "unlisted" })
        assert.equal(created.url, path)
        inventory[path] = { sid: created.sid }
        save()
    }
    const endpoint = "/api/games/" + inventory[path].sid
    const game = await api(endpoint)
    const source = await api(endpoint + "/source")
    const current = source.files.filter(({ text }) => typeof text === "string").map(({ name, text }) => ({ name, text }))
        .sort((a, b) => a.name.localeCompare(b.name))
    if (JSON.stringify(current) !== JSON.stringify(files)) {
        const pushed = await api(endpoint + "/source", "PUT", { expect: game.head, files })
        assert.equal(pushed.buildError, null, path + ": " + pushed.buildError)
    }
    const cover = readFileSync(join(examples, slug, "cover.jpg"))
    const sha256 = createHash("sha256").update(cover).digest("hex")
    if (inventory[path].cover !== sha256) {
        const response = await fetch(stage + endpoint + "/assets/cover.jpg", {
            method: "PUT", headers: { authorization: "Bearer " + token, "content-type": "image/jpeg" }, body: cover,
        })
        const result = await response.json()
        assert.ok(response.ok && result.buildError === null, `${path} cover: ${response.status} ${result.error ?? result.buildError ?? ""}`)
        inventory[path].cover = sha256
        save()
    }
    if (game.page !== "game") await api("/api/carts/" + inventory[path].sid + "/settings", "POST", { page: "game", visibility: "unlisted" })
    const verified = await api(endpoint)
    assert.equal(verified.live, verified.head, path + " is not live")
    assert.equal(verified.visibility, "unlisted", path + " is " + verified.visibility)
    assert.equal(verified.page, "game", path + " opens its " + verified.page)
    // Staging builds every cart on the line its deploy names, whatever oj.json asks.
    console.log(slug, inventory[path].sid, verified.head.slice(0, 8), verified.runtime, verified.visibility, stage + path)
}
