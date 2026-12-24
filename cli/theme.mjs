/**
 * `ojplay theme`: OneJS's themes, from onejs.com into a Unity project.
 *
 * `theme add <theme>` does everything a command can. What needs a person, one
 * link to open the first time, it prints, and exits 4: the same command run
 * again goes on from there. It never waits and never asks, so an agent can run it.
 *
 * The login is onejs.com's own and only gets themes. It is kept apart from
 * `ojplay login`'s, in ~/.onejs-play/themes.json, and each goes only to its own
 * site: nothing here reads OJ_TOKEN or the cart login's file.
 */
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { ANYWHERE } from "../build/command.mjs"
import { home } from "./local.mjs"
import { deviceName } from "./login.mjs"
import { oneJSOf, unityProjectOf } from "./unity.mjs"
import { install, readPackage } from "./unitypackage.mjs"

const DEFAULT_THEMES_SITE = "https://onejs.com"
/** A person has something to do; then the same command again. */
export const NEEDS_PERSON = 4

const themesSite = (site) => new URL(site ?? process.env.OJ_THEMES_SITE ?? DEFAULT_THEMES_SITE).origin

/** Asks the site. The login goes with it only when given, and never past a redirect. */
async function ask(site, pathname, { method = "GET", body, token } = {}) {
    let response
    try {
        response = await fetch(`${site}/api/themes${pathname}`, {
            method, redirect: "error", signal: AbortSignal.timeout(30_000),
            headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
            body: body === undefined ? undefined : JSON.stringify(body),
        })
    } catch (error) {
        throw new Error(`${site} did not answer. Check the network, then run this again`, { cause: error })
    }
    const answer = await response.json().catch(() => null)
    if (answer === null) throw new Error(`${site} answered ${response.status} and nothing this command can read`)
    return { status: response.status, body: answer }
}

const refusal = (answer) => new Error(answer.body.error ?? `the site answered ${answer.status}`)

/** The files a login may be in: home, or the project's Library (which git ignores) where home cannot be written, as in a sandbox. */
const loginFiles = (project) => [path.join(home(), "themes.json"), ...(project === null ? [] : [path.join(project, "Library", "OneJS", "themes.json")])]

function readLogins(file) {
    try { return JSON.parse(fs.readFileSync(file, "utf8")) } catch { return {} }
}

/** What this machine holds for the site: { token, handle }, or { pending: { code, url, poll, until } }, or null. */
function loginFor(site, project) {
    for (const file of loginFiles(project)) {
        const login = readLogins(file)[site]
        if (login !== undefined) return login
    }
    return null
}

function saveLogin(site, project, login) {
    forgetLogin(site, project)
    const files = loginFiles(project)
    for (const file of files) {
        try {
            fs.mkdirSync(path.dirname(file), { recursive: true })
            fs.writeFileSync(file, JSON.stringify({ ...readLogins(file), [site]: login }, null, 4) + "\n", { mode: 0o600 })
            fs.chmodSync(file, 0o600)
            return
        } catch (error) {
            if (file === files.at(-1)) throw new Error(`the login could not be saved in ${file}: ${error.message}`, { cause: error })
        }
    }
}

function forgetLogin(site, project) {
    for (const file of loginFiles(project)) {
        const { [site]: had, ...rest } = readLogins(file)
        if (had === undefined) continue
        try { fs.writeFileSync(file, JSON.stringify(rest, null, 4) + "\n", { mode: 0o600 }) } catch { /* a home nobody can write holds nothing we wrote */ }
    }
}

/** The JSRunner apps in the project: each is a folder named ~ with a package.json. */
export function appsOf(project) {
    const apps = []
    const visit = (folder) => {
        for (const entry of fs.readdirSync(path.join(project, folder), { withFileTypes: true })) {
            if (!entry.isDirectory() || entry.name.startsWith(".")) continue
            const at = `${folder}/${entry.name}`
            if (entry.name === "~") { if (fs.existsSync(path.join(project, at, "package.json"))) apps.push(at) }
            else if (!entry.name.endsWith("~") && entry.name !== "node_modules") visit(at)
        }
    }
    visit("Assets")
    return apps
}

/** The app that gets the theme: --app's, or the only one, or null when there is none. */
function appFor(project, wanted, cwd) {
    const apps = appsOf(project)
    const choices = () => apps.map((app) => `  --app ${/\s/.test(app) ? `"${path.posix.dirname(app)}"` : path.posix.dirname(app)}`).join("\n")
    if (wanted !== undefined) {
        const full = [path.resolve(cwd, wanted), path.resolve(project, wanted)]
        const found = apps.find((app) => full.some((f) => f === path.join(project, app) || path.join(f, "~") === path.join(project, app)))
        if (found === undefined) throw new Error(apps.length === 0 ? "There is no OneJS app in this project, so leave --app out" : `There is no OneJS app at ${wanted}. This project has:\n${choices()}`)
        return found
    }
    if (apps.length > 1) {
        // Run from inside one of them, it means that one.
        const here = apps.find((app) => `${path.resolve(cwd)}${path.sep}`.startsWith(path.join(project, app) + path.sep))
        if (here === undefined) throw new Error(`This project has ${apps.length} OneJS apps. Say which one gets the theme, with one of:\n${choices()}`)
        return here
    }
    return apps[0] ?? null
}

/** Is version `have` older than `need`? Only for plain x.y.z; anything else is not judged. */
export function older(have, need) {
    const parts = (v) => /^(\d+)\.(\d+)\.(\d+)/.exec(v ?? "")?.slice(1).map(Number)
    const a = parts(have), b = parts(need)
    if (!a || !b) return false
    for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i]
    return false
}

function versionIn(folder) {
    try { return JSON.parse(fs.readFileSync(path.join(folder, "package.json"), "utf8")).version ?? null } catch { return null }
}

const field = (asset, name) => new RegExp(`^  ${name}: (.*)$`, "m").exec(asset)?.[1].trim().replace(/^(['"])(.*)\1$/, "$2") ?? ""

/** What a theme's Pack asset says: its folder under @packs, its version, and the GUID of each source file. */
export function packOf(assets) {
    for (const { bytes, path: at } of assets) {
        if (bytes === null || !at.endsWith(".asset")) continue
        const text = bytes.toString("utf8")
        const files = [...text.matchAll(/^ {2}- path: (.+)\r?\n {4}content: \{fileID: \d+, guid: ([0-9a-f]{32})/gm)].map((m) => ({ path: m[1].trim(), guid: m[2] }))
        const slug = field(text, "_slug"), namespace = field(text, "_namespace")
        if (files.length === 0 || !/^[\w-]+$/.test(slug) || !/^[\w-]*$/.test(namespace)) continue
        if (files.some((file) => !/^[\w-]+(\.[\w-]+)*(\/[\w-]+(\.[\w-]+)*)*$/.test(file.path))) continue
        return { asset: at, slug, version: field(text, "_version"), folder: namespace === "" ? slug : `@${namespace}/${slug}`, files }
    }
    return null
}

/** The folder this app keeps packs in: @cartridges in an app from before the rename, as JSRunner decides it, or one whose build only looks there. */
function packsFolder(app) {
    if (fs.existsSync(path.join(app, "@packs"))) return "@packs"
    if (fs.existsSync(path.join(app, "@cartridges"))) return "@cartridges"
    try {
        const plugin = fs.readFileSync(path.join(app, "node_modules", "onejs-unity", "src", "esbuild", "themes.mjs"), "utf8")
        return plugin.includes("@packs") ? "@packs" : "@cartridges"
    } catch {
        return "@packs"
    }
}

/** The source files as they are in the project now, before an update replaces them. */
function sourcesBefore(project, pack) {
    const before = new Map()
    for (const file of pack.files) {
        const at = path.join(project, path.posix.dirname(pack.asset), `${file.path}.txt`)
        if (fs.existsSync(at)) before.set(file.guid, fs.readFileSync(at, "utf8"))
    }
    return before
}

/**
 * The theme's source in the app, where JSRunner's Packs tab would extract it.
 * A file somebody changed there is theirs and stays. Answers those kept.
 */
function extract(app, pack, assets, before) {
    const folder = path.join(app, packsFolder(app), ...pack.folder.split("/"))
    const kept = []
    fs.mkdirSync(folder, { recursive: true })
    for (const file of pack.files) {
        const asset = assets.find((a) => a.guid === file.guid)
        if (asset === undefined || asset.bytes === null) throw new Error(`the package has no ${file.path}`)
        const text = asset.bytes.toString("utf8"), target = path.join(folder, ...file.path.split("/"))
        const had = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : null
        if (had !== null && had !== text && had !== before.get(file.guid)) { kept.push(target); continue }
        fs.mkdirSync(path.dirname(target), { recursive: true })
        fs.writeFileSync(target, text)
    }
    // The header OneJS's Packs tab reads to tell whether this copy is current (PackTypeGenerator.cs).
    if (kept.length === 0) fs.writeFileSync(path.join(folder, `${pack.slug}.d.ts`), `// Auto-generated by OneJS Pack: ${pack.slug}\n// Version: ${pack.version}\n\nexport {};\n`)
    return { folder, kept }
}

/** A working login's token, or null after printing what the person has to do. */
async function loggedIn(site, project, { hasInvoice, print, say }) {
    const login = loginFor(site, project)
    if (login?.token) return login.token
    const show = (pending) => {
        print(`Give this link to the person: ${pending.url}`)
        print(`They open it, sign in and press Allow (code ${pending.code})${hasInvoice ? "" : ", and enter their Asset Store invoice number there if they have one"}. Then run the same command again.`)
    }
    if (login?.pending && login.pending.until > Date.now()) {
        const polled = await ask(site, "/login/poll", { method: "POST", body: { poll: login.pending.poll } })
        if (polled.status === 200) {
            saveLogin(site, project, { token: polled.body.token, handle: polled.body.handle })
            say(`logged in to ${new URL(site).host} as ${polled.body.handle}`)
            return polled.body.token
        }
        if (polled.status === 202) {
            say("nobody has pressed Allow yet")
            show(login.pending)
            return null
        }
        if (polled.status !== 410) {
            forgetLogin(site, project)
            throw refusal(polled)
        }
        say("that link expired; here is a new one")
    }
    const started = await ask(site, "/login", { method: "POST", body: { device: deviceName(), invoice: hasInvoice } })
    if (started.status !== 200) throw refusal(started)
    const pending = { code: started.body.code, url: started.body.url, poll: started.body.poll, until: Date.now() + started.body.expiresIn * 1000 }
    saveLogin(site, project, { pending })
    show(pending)
    return null
}

async function download(site, link) {
    const url = new URL(link.url)
    if (url.origin !== site) throw new Error(`the site gave a link to somewhere else (${url.host}), so nothing was downloaded`)
    let bytes
    try {
        const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(300_000) })
        if (!response.ok) throw new Error(String(response.status))
        bytes = Buffer.from(await response.arrayBuffer())
    } catch (error) {
        throw new Error(`the download stopped (${/^\d{3}$/.test(error.message) ? error.message : "the connection failed"}). Run this again`, { cause: error })
    }
    if (createHash("sha256").update(bytes).digest("hex") !== link.sha256) throw new Error("the download arrived damaged, so nothing was installed. Run this again")
    return bytes
}

/** `ojplay theme add <theme>`. Answers the exit code. */
export async function addTheme(slug, { cwd = process.cwd(), invoice, app: wantedApp, site: wantedSite, say = console.error, print = console.log } = {}) {
    const site = themesSite(wantedSite)
    const project = unityProjectOf(cwd)
    if (project === null) throw new Error("This is not a Unity project. Run it in the project's folder, the one with Assets in it")
    const { themes } = (await ask(site, "")).body
    const theme = themes?.find((t) => t.slug === slug)
    if (theme === undefined) throw new Error(`${slug === undefined ? "Which theme" : `There is no theme called ${slug}`}? The themes are ${(themes ?? []).map((t) => t.slug).join(", ")}`)
    const app = appFor(project, wantedApp, cwd)

    const token = await loggedIn(site, project, { hasInvoice: invoice !== undefined, print, say })
    if (token === null) return NEEDS_PERSON
    const call = (pathname, body) => ask(site, pathname, { method: "POST", body, token })
    const endedLogin = () => {
        forgetLogin(site, project)
        say("this machine's login has ended")
        return addTheme(slug, { cwd, invoice, app: wantedApp, site: wantedSite, say, print })
    }

    let link = await call(`/${slug}/link`)
    if (link.status === 401) return endedLogin()
    if (link.body.why === "locked" && invoice !== undefined) {
        const redeemed = await call("/redeem", { invoice })
        if (redeemed.status === 401) return endedLogin()
        if (redeemed.status !== 200) throw refusal(redeemed)
        say("the invoice unlocked the themes for this account")
        link = await call(`/${slug}/link`)
    }
    if (link.body.why === "locked") {
        say(link.body.error)
        print(`Give this link to the person: ${link.body.link}`)
        print(`${link.body.todo} Then run the same command again.`)
        return NEEDS_PERSON
    }
    if (link.status !== 200) throw refusal(link)

    const assets = readPackage(await download(site, link.body))
    const pack = packOf(assets)
    if (pack === null) throw new Error("the package has no theme in it")
    const before = sourcesBefore(project, pack)
    const { files, changed } = install(project, assets)
    const packAsset = files.get(assets.find((a) => a.path === pack.asset).guid)
    say(`${theme.name} ${link.body.version} is in ${path.posix.dirname(packAsset)}${changed > 0 ? ` (${changed} files updated)` : ""}`)

    const onejs = oneJSOf(project)
    if (onejs === null) say("this project has no OneJS yet, which the theme needs: https://onejs.com/docs/ai-setup")
    else if (older(versionIn(onejs), theme.onejs)) say(`this theme needs OneJS ${theme.onejs} or newer, and this project has ${versionIn(onejs)}: update OneJS`)

    if (app === null) {
        print(`${theme.name} is in the project, which has no OneJS app yet. Once it has one, run this command again to put the theme in it.`)
        return 0
    }
    const root = path.join(project, app)
    const { folder, kept } = extract(root, pack, assets, before)
    say(`its source is in ${path.relative(project, folder).split(path.sep).join("/")}`)
    for (const file of kept) say(`left as it was, since it has changes of your own: ${path.relative(project, file).split(path.sep).join("/")}`)
    const ui = versionIn(path.join(root, "node_modules", "onejs-ui"))
    print(`${theme.name} is in ${app}. To use it:`)
    if (ui === null || older(ui, theme.onejsUi)) print(`  npm install onejs-ui@latest      in ${app}`)
    print(`  import "onejs:themes"`)
    print(`  import { ThemeProvider } from "onejs-ui"`)
    print(`  <ThemeProvider theme="${slug}">...</ThemeProvider>      around the app`)
    return 0
}

/** `ojplay theme list`. */
export async function listThemes({ cwd = process.cwd(), site: wantedSite, say = console.error, print = console.log } = {}) {
    const site = themesSite(wantedSite), project = unityProjectOf(cwd)
    const token = loginFor(site, project)?.token
    let answer = await ask(site, "", { token })
    if (answer.status === 401) {
        forgetLogin(site, project)
        answer = await ask(site, "")
    }
    if (answer.status !== 200) throw refusal(answer)
    const { handle, owned = [], themes } = answer.body
    for (const theme of themes) print(`${theme.slug.padEnd(12)} ${theme.name} ${theme.version}`)
    if (handle === undefined) say(`not logged in; ${ANYWHERE} theme add <theme> starts that`)
    else say(`${handle} has ${owned.length === 0 ? "none of them yet" : owned.length === themes.length ? "them all" : owned.join(", ")}`)
    return 0
}

/** `ojplay theme logout`: the site forgets the login, then this machine does. */
export async function logoutThemes({ cwd = process.cwd(), site: wantedSite, say = console.error } = {}) {
    const site = themesSite(wantedSite), project = unityProjectOf(cwd)
    const token = loginFor(site, project)?.token
    forgetLogin(site, project)
    if (token !== undefined) {
        try { await ask(site, "/logout", { method: "POST", token }) } catch (error) { say(`${error.message}. The login is gone from this machine; end it on ${site}/account too`); return 1 }
    }
    say(token === undefined ? "was not logged in" : "logged out")
    return 0
}

export async function theme(args, options) {
    const [what, slug, ...more] = args
    if (more.length > 0) throw new Error("one theme at a time")
    if (what === "add") return addTheme(slug, options)
    if (what === "list") return listThemes(options)
    if (what === "logout") return logoutThemes(options)
    throw new Error(`theme takes add <theme>, list or logout${what === undefined ? "" : `, not ${what}`}`)
}
