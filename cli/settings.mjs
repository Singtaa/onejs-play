/**
 * `ojplay settings [cart] --private | --unlisted | --source-private`: make one
 * of this account's carts more private, through POST /api/carts/<cart>/settings.
 *
 * Only ever toward private. Making a cart or its source more public is the
 * owner's, signed in on the site (Sai, 30 Sep 2026), so `--public`,
 * `--source-public` and an `--unlisted` that would open a Private cart are
 * refused here before anything is asked. The site holds an agent login to the
 * same rule; this holds a full token to it too, since the command has no way to
 * know who is typing. Without it an agent asked to make a cart private found
 * only the Settings page in the CLI's words, guessed an API and gave up (Win
 * 003's cold run, 3 Dec 2026).
 */
import { mine, sidOf, siteOrigin, tokenOf } from "./site.mjs"
import { COMMAND } from "../build/command.mjs"

/** The cart a word names: { address: "@handle/name" } or { sid }, read as clone reads it. Null for anything else. */
export function cartWord(what) {
    const text = String(what ?? "").trim()
    const address = /^(?:https?:\/\/[^/]+\/)?(@[A-Za-z0-9-]+\/[A-Za-z0-9-]+?)(?:\.git|\/edit)?\/?$/.exec(text)
    if (address) return { address: address[1].toLowerCase() }
    const sid = /^(?:https?:\/\/[^/]+\/[cg]\/)?([a-z0-9]{12})(?:\.git|\/edit)?\/?$/.exec(text)
    if (sid) return { sid: sid[1] }
    return null
}

/** Who can see a cart, least first. */
const EXPOSURE = { private: 0, unlisted: 1, public: 2 }

const WORD = { private: "Private", unlisted: "Unlisted", public: "Public" }

/** A row of /api/me/carts as one line: its address, who can play it and whose eyes its source is open to. */
const describe = (c) => `${c.address} is ${WORD[c.visibility]}, its source ${c.repoPublic ? "public" : "private"}`

/**
 * What the flags ask the site for, given the cart as it is: { body } to send,
 * { already } when it is that private already, or { refused } with the line
 * that says why not. `settingsUrl` is where its owner opens it up.
 */
export function settingsAsk(cart, { private: hidden = false, unlisted = false, sourcePrivate = false, opening = null }, settingsUrl) {
    const owner = `Making a cart or its source more public is its owner's, signed in on the site: ${settingsUrl}`
    if (opening !== null) return { refused: `${COMMAND} settings only makes a cart more private, so ${opening} is not one of its flags. ${owner}` }
    if (hidden && unlisted) return { refused: "--private and --unlisted are two different answers to who can play it: one or the other" }
    const visibility = hidden ? "private" : unlisted ? "unlisted" : undefined
    if (visibility !== undefined && EXPOSURE[visibility] > EXPOSURE[cart.visibility]) {
        return { refused: `${describe(cart)}, and --${visibility} would let more people play it. ${owner}` }
    }
    const body = {}
    if (visibility !== undefined && visibility !== cart.visibility) body.visibility = visibility
    if ((hidden || sourcePrivate) && cart.repoPublic) body.source = "private"
    if (Object.keys(body).length === 0) return { already: describe(cart) }
    return { body }
}

/**
 * Applies the flags to `what` (@handle/name, a cart's sid or its URL), or to
 * this folder's cart when `what` is empty or `sid` names one. With no flag it
 * says how the cart stands and what the command can do. Answers the exit code;
 * every line goes through `say`.
 */
export async function cartSettings(root, what, { say, sid = null, private: hidden = false, unlisted = false, sourcePrivate = false, opening = null }) {
    const bearer = tokenOf(root)
    if (!bearer) {
        say(`changing a cart's settings needs a login: ${COMMAND} login, or set OJ_TOKEN`)
        return 1
    }
    let named
    if (what) {
        named = cartWord(what)
        if (named === null) {
            say(`${COMMAND} settings takes a cart's @handle/name, its sid or its URL, not "${String(what).trim()}"`)
            return 1
        }
    } else {
        try {
            named = { sid: sid ?? await sidOf(root, bearer) }
        } catch (e) {
            say(e.message)
            return 1
        }
    }
    const { carts } = await mine(bearer)
    const cart = named.sid
        ? carts.find((c) => c.cart === named.sid)
        : carts.find((c) => new URL(c.url, siteOrigin()).pathname.toLowerCase() === "/" + named.address)
    if (cart === undefined) {
        say(`this account has no cart at ${named.sid ?? named.address}: ${COMMAND} settings changes this account's own carts, and ${COMMAND} list shows them`)
        return 1
    }
    const settingsUrl = `${siteOrigin()}/c/${cart.cart}/settings`
    if (!hidden && !unlisted && !sourcePrivate && opening === null) {
        say(`${describe(cart)}. --private: only you can play it or see its code. --unlisted: anyone with the link can play it, and it is off the lists. --source-private: only you see its code. Making it more public is its owner's: ${settingsUrl}`)
        return 0
    }
    const ask = settingsAsk(cart, { private: hidden, unlisted, sourcePrivate, opening }, settingsUrl)
    if (ask.refused) {
        say(ask.refused)
        return 1
    }
    if (ask.already) {
        say(`${ask.already} already; nothing was changed`)
        return 0
    }
    const response = await fetch(`${siteOrigin()}/api/carts/${cart.cart}/settings`, {
        method: "POST",
        headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
        body: JSON.stringify(ask.body),
    })
    const text = await response.text()
    let body
    try { body = JSON.parse(text) } catch { body = { error: `${response.status} from the site: ${text.slice(0, 200)}` } }
    if (!response.ok) {
        say(`could not change ${cart.address}: ${body.error ?? response.status}`)
        return 1
    }
    say(`${describe({ ...cart, ...body, address: body.address ?? cart.address })} now`)
    return 0
}
