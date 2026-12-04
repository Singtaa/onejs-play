/**
 * `ojplay fork <cart> [new name]`: a copy of somebody's cart on the site,
 * under this login, cloned here.
 *
 * The site makes the copy (POST /api/games/<sid>/fork, or by address
 * /api/carts/@handle/name/fork): its git history starts from the source's,
 * and its page and JSON credit the source. A cart copied file by file into
 * `ojplay new` has neither, which is what an agent did when there was no
 * command for this (Win 003's cold run, 3 Dec 2026).
 */
import fs from "node:fs"
import { cloneCart } from "./login.mjs"
import { folderFor, siteOrigin, tokenOf } from "./site.mjs"
import { setupStore } from "./store.mjs"
import { COMMAND } from "../build/command.mjs"

/** The fork route for what clone takes: @handle/name, a sid, or either as a URL. Null for anything else. */
export function forkRoute(what) {
    const text = String(what ?? "").trim()
    const origin = /^https?:\/\//.test(text) ? new URL(text).origin : siteOrigin()
    const address = /^(?:https?:\/\/[^/]+\/)?@([A-Za-z0-9-]+)\/([A-Za-z0-9-]+?)(?:\.git|\/edit)?\/?$/.exec(text)
    if (address) return `${origin}/api/carts/@${address[1]}/${address[2]}/fork`
    const sid = /^(?:https?:\/\/[^/]+\/[cg]\/)?([a-z0-9]{12})(?:\.git|\/edit)?\/?$/.exec(text)
    if (sid) return `${origin}/api/games/${sid[1]}/fork`
    return null
}

/**
 * Forks `what` as `name` (the source's own name when absent) and clones the
 * copy into ./<its address name> under `root`. `private` makes the copy and
 * its source Private from the start, as `push --private` does a first push. Answers the exit code; every
 * line it has to say goes through `say`, plain enough for an agent to act on.
 */
export async function forkCart(root, what, name, { say, private: hidden = false }) {
    const route = forkRoute(what)
    if (route === null) {
        say(`${COMMAND} fork takes a cart's @handle/name, its sid or its URL, not "${String(what ?? "").trim()}"`)
        return 1
    }
    const bearer = tokenOf(root)
    if (!bearer) {
        say(`forking makes a cart on your account, which needs a login: ${COMMAND} login, or set OJ_TOKEN`)
        return 1
    }
    const response = await fetch(route, {
        method: "POST",
        headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
        body: JSON.stringify({ ...(name ? { name } : {}), ...(hidden ? { private: true } : {}) }),
    })
    const text = await response.text()
    let body
    try { body = JSON.parse(text) } catch { body = { error: `${response.status} from the site: ${text.slice(0, 200)}` } }
    if (response.status === 409 && typeof body.suggestion === "string") {
        say(`${body.error} Run: ${COMMAND} fork ${what} "${body.suggestion}"`)
        return 1
    }
    if (!response.ok) {
        say(`could not fork ${what}: ${body.error ?? response.status}`)
        return 1
    }
    const slug = String(body.url).split("/").pop()
    const into = folderFor(slug, root)
    const site = new URL(route).origin
    const source = body.forkedFrom?.address ?? String(what)
    say(`forked ${source} as ${site}${body.url}; its history starts from the source's, and its page credits it`)
    if (fs.existsSync(into) && fs.readdirSync(into).length > 0) {
        say(`the fork is on the site, but ${into} already has files in it: ${COMMAND} clone ${site}${body.url} <another folder>`)
        return 1
    }
    const code = await cloneCart(body.clone, into, { bearer })
    if (code !== 0) {
        say(`the fork is on the site, but cloning it failed: ${COMMAND} clone ${site}${body.url}`)
        return code
    }
    for (const line of setupStore(into)) say(line)
    say(`cloned into ${into}; change it, commit, and ${COMMAND} push puts it live at ${site}${body.url}`)
    return 0
}
