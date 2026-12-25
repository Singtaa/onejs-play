/**
 * `ojplay theme`: OneJS's themes, from onejs.com into a Unity project or a cart.
 *
 * `theme add <theme>` needs the person's invoice number once on a machine. With
 * --invoice it logs in with that and does the rest. Without it, it says what to
 * ask the person and exits 4. With --link it prints a link for the person instead,
 * where they sign in and enter the number themselves, and the same command run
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
import { ignoreLocally, init } from "./init.mjs"
import { home } from "./local.mjs"
import { deviceName } from "./login.mjs"
import { GUIDE, cartRecord, demoInApp, digest, filesForCart, hasDemo, putFiles, putInCart, sourceOf } from "./theme-files.mjs"
import { version } from "./site.mjs"
import { oneJSOf, unityProjectOf } from "./unity.mjs"
import { install, readPackage } from "./unitypackage.mjs"

const DEFAULT_THEMES_SITE = "https://onejs.com"
/** A person has something to say or do; then the command again. */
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

/** Where a login is kept when home cannot be written, as in a sandbox: the project's Library, which git ignores, or the cart's .oj. */
const spareHome = (project, cwd) => (project === null ? path.join(cwd, ".oj") : path.join(project, "Library", "OneJS"))

/** The files a login may be in: home, or `spare`. */
const loginFiles = (spare) => [path.join(home(), "themes.json"), path.join(spare, "themes.json")]

function readLogins(file) {
    try { return JSON.parse(fs.readFileSync(file, "utf8")) } catch { return {} }
}

/** What this machine holds for the site: { token }, or { pending: { code, url, poll, until } }, or null. */
function loginFor(site, spare) {
    for (const file of loginFiles(spare)) {
        const login = readLogins(file)[site]
        if (login !== undefined) return login
    }
    return null
}

function saveLogin(site, spare, login) {
    forgetLogin(site, spare)
    const files = loginFiles(spare)
    for (const file of files) {
        try {
            fs.mkdirSync(path.dirname(file), { recursive: true })
            fs.writeFileSync(file, JSON.stringify({ ...readLogins(file), [site]: login }, null, 4) + "\n", { mode: 0o600 })
            fs.chmodSync(file, 0o600)
            if (path.basename(spare) === ".oj" && file === files.at(-1)) ignoreLocally(path.dirname(spare), ".oj\n")
            return
        } catch (error) {
            if (file === files.at(-1)) throw new Error(`the login could not be saved in ${file}: ${error.message}`, { cause: error })
        }
    }
}

function forgetLogin(site, spare) {
    for (const file of loginFiles(spare)) {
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

/** The manifest names OneJS, which a project does before Unity has opened it and fetched its packages. */
function asksForOneJS(project) {
    try {
        return JSON.parse(fs.readFileSync(path.join(project, "Packages", "manifest.json"), "utf8")).dependencies?.["com.singtaa.onejs"] !== undefined
    } catch { return false }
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

/**
 * The theme's source in the app, where JSRunner's Packs tab would extract it.
 * A file somebody changed there is theirs and stays. Answers those kept.
 */
function extract(app, pack, assets, was) {
    const folder = path.join(app, packsFolder(app), ...pack.folder.split("/"))
    const kept = putFiles(folder, pack.files.map((file) => ({ to: file.path, bytes: sourceOf(assets, file), was: was(file.guid) })))
    // The header OneJS's Packs tab reads to tell whether this copy is current (PackTypeGenerator.cs).
    if (kept.length === 0) fs.writeFileSync(path.join(folder, `${pack.slug}.d.ts`), `// Auto-generated by OneJS Pack: ${pack.slug}\n// Version: ${pack.version}\n\nexport {};\n`)
    return { folder, kept: kept.map((name) => path.join(folder, ...name.split("/"))) }
}

/** --link is left out: an agent told of it here ran that by itself and never asked for the number. */
function askForInvoice(print) {
    print("Ask the person for the invoice number of their OneJS purchase on the Asset Store, and wait for the answer. It starts with IN and is in the receipt Unity emailed. It is not a password: onejs.com only checks it with Unity.")
    print("Then run the same command again with --invoice <number>. It's needed once on this machine.")
}

/** Logs this machine in with the invoice number, which is sent once and never kept. */
async function loginWithInvoice(site, spare, invoice) {
    const answer = await ask(site, "/login/invoice", { method: "POST", body: { invoice, device: deviceName() } })
    if (answer.status !== 200) throw refusal(answer)
    saveLogin(site, spare, { token: answer.body.token })
    return answer.body.token
}

/** A login's token by link, or null after printing what the person has to do. */
async function loginByLink(site, spare, { print, say }) {
    const login = loginFor(site, spare)
    const show = (pending) => {
        print(`Give this link to the person: ${pending.url}`)
        print(`They open it, sign in, press Allow (code ${pending.code}) and enter their Asset Store invoice number there. Then run the same command again.`)
    }
    if (login?.pending && login.pending.until > Date.now()) {
        const polled = await ask(site, "/login/poll", { method: "POST", body: { poll: login.pending.poll } })
        if (polled.status === 200) {
            saveLogin(site, spare, { token: polled.body.token })
            say(`logged in to ${new URL(site).host} as ${polled.body.handle}`)
            return polled.body.token
        }
        if (polled.status === 202) {
            say("nobody has pressed Allow yet")
            show(login.pending)
            return null
        }
        if (polled.status !== 410) {
            forgetLogin(site, spare)
            throw refusal(polled)
        }
        say("that link expired; here is a new one")
    }
    const started = await ask(site, "/login", { method: "POST", body: { device: deviceName() } })
    if (started.status !== 200) throw refusal(started)
    const pending = { code: started.body.code, url: started.body.url, poll: started.body.poll, until: Date.now() + started.body.expiresIn * 1000 }
    saveLogin(site, spare, { pending })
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
export async function addTheme(slug, { cwd = process.cwd(), invoice, link: byLink = false, app: wantedApp, demo = false, site: wantedSite, say = console.error, print = console.log } = {}) {
    const site = themesSite(wantedSite)
    const project = unityProjectOf(cwd)
    if (project === null) checkCart(cwd, slug, { demo, app: wantedApp })
    const spare = spareHome(project, cwd)
    const { themes } = (await ask(site, "")).body
    const theme = themes?.find((t) => t.slug === slug)
    if (theme === undefined) throw new Error(`${slug === undefined ? "Which theme" : `There is no theme called ${slug}`}? The themes are ${(themes ?? []).map((t) => t.slug).join(", ")}`)
    if (project === null) await checkEngine(theme)
    const app = project === null ? null : appFor(project, wantedApp, cwd)

    const linkWith = (token) => ask(site, `/${slug}/link`, { method: "POST", token })
    const known = loginFor(site, spare)?.token
    let link = known === undefined ? null : await linkWith(known)
    if (link?.status === 401) {
        forgetLogin(site, spare)
        say("this machine's login has ended")
        link = null
    }
    if (invoice !== undefined && (link === null || link.body.why === "locked")) link = await linkWith(await loginWithInvoice(site, spare, invoice))
    else if (link === null && byLink) {
        const token = await loginByLink(site, spare, { print, say })
        if (token === null) return NEEDS_PERSON
        link = await linkWith(token)
    } else if (link === null) {
        askForInvoice(print)
        return NEEDS_PERSON
    }
    if (link.body.why === "locked") {
        say(link.body.error)
        if (byLink) {
            print(`Give this link to the person: ${site}/account`)
            print("They enter their Asset Store invoice number there. Then run the same command again.")
        } else askForInvoice(print)
        return NEEDS_PERSON
    }
    if (link.status !== 200) throw refusal(link)

    const assets = readPackage(await download(site, link.body))
    const pack = packOf(assets)
    if (pack === null) throw new Error("the package has no theme in it")
    if (demo && !hasDemo(assets, pack)) throw new Error(`${theme.name} ${link.body.version} has no demo in it. Run this without --demo`)
    if (project === null) return addToCart(cwd, assets, pack, theme, { demo, say, print })

    const { files, before } = install(project, assets)
    const was = (guid) => (before.has(guid) ? digest(before.get(guid)) : undefined)
    const whereIs = (at) => files.get(assets.find((a) => a.path === at)?.guid)
    const shown = (file) => path.relative(project, file).split(path.sep).join("/")
    say(`${theme.name} ${link.body.version} is in ${path.posix.dirname(whereIs(pack.asset))}${before.size > 0 ? ` (${before.size} files updated)` : ""}`)
    const guide = whereIs(`${path.posix.dirname(pack.asset)}/${GUIDE}`)

    const onejs = oneJSOf(project)
    if (onejs === null && asksForOneJS(project)) say("Unity has not fetched this project's OneJS yet: it does when it opens the project")
    else if (onejs === null) say("this project has no OneJS yet, which the theme needs: https://onejs.com/docs/ai-setup")
    else if (older(versionIn(onejs), theme.onejs)) say(`this theme needs OneJS ${theme.onejs} or newer, and this project has ${versionIn(onejs)}: update OneJS`)

    if (app === null) {
        print(`${theme.name} is in the project, which has no OneJS app yet. Once it has one, run this command again to put the theme in it.`)
        printGuide(guide, print)
        return 0
    }
    const root = path.join(project, app)
    const { folder, kept } = extract(root, pack, assets, was)
    say(`its source is in ${shown(folder)}`)
    // A demo that is there from an earlier run goes along with the theme; only --demo brings one, or a file somebody deleted.
    const demoFiles = demoInApp(assets, pack).filter((file) => demo || fs.existsSync(path.join(root, ...file.to.split("/"))))
    if (demoFiles.length > 0) {
        kept.push(...putFiles(root, demoFiles.map((file) => ({ ...file, was: was(file.guid) }))).map((name) => path.join(root, ...name.split("/"))))
        say(`its demo is in ${app}/${slug}-demo`)
    }
    sayKept(kept.map(shown), say)
    const ui = versionIn(path.join(root, "node_modules", "onejs-ui"))
    print(demo ? `${theme.name} is in ${app}, with its demo. To start the demo, in the app's index.tsx:` : `${theme.name} is in ${app}. To use it:`)
    if (ui === null || older(ui, theme.onejsUi)) print(`  npm install onejs-ui@latest      in ${app}`)
    if (demo) print(`  import "./${slug}-demo"`)
    else {
        print(`  import "onejs:themes"`)
        print(`  import { GameScreen, ThemeProvider } from "onejs-ui"`)
        printAround(slug, print)
        print("The theme draws onejs-ui's controls. Use those in place of onejs-react's, ScrollArea in place of ScrollView, and the theme's colors in place of fixed ones.")
        print("The JSRunner's Packs list needs nothing: that is for a package imported by hand.")
    }
    printGuide(guide, print)
    return 0
}

function sayKept(names, say) {
    for (const name of names) say(`left as it was, since it has changes of your own: ${name}`)
}

/** GameScreen is named because an app without it builds and type checks, then draws nothing. */
function printAround(slug, print) {
    print(`  <ThemeProvider theme="${slug}"><GameScreen fit>...</GameScreen></ThemeProvider>      around the app`)
    print("Keep both: without GameScreen, ScrollArea, Window and others stop with an error and nothing is drawn.")
}

function printGuide(guide, print) {
    if (guide) print(`How to build with it, and its demo's code explained: ${guide}`)
}

/** Throws unless the theme can go in this folder: a cart, or with --demo an empty folder, or the cart an earlier --demo made there. */
function checkCart(root, slug, { demo, app }) {
    if (app !== undefined) throw new Error("--app names a OneJS app in a Unity project, and this is not a Unity project")
    const empty = !fs.existsSync(root) || fs.readdirSync(root).every((name) => name.startsWith("."))
    const isCart = fs.existsSync(path.join(root, "oj.json"))
    if (demo && !empty && !(isCart && slug !== undefined && cartRecord(root, slug).demo)) throw new Error("This is not a Unity project, and outside one --demo makes a new cart, in an empty folder. Run it in one")
    if (!demo && !isCart) throw new Error("This is not a Unity project or a cart. Run it in the project's folder, the one with Assets in it, or in the cart's, the one with oj.json")
}

/**
 * Throws while play.onejs.com's engine has an older onejs-ui than the theme needs:
 * a cart runs on the engine's own, whatever it installs. A site that doesn't say
 * which one its engine has is from before 0.0.7.
 */
async function checkEngine({ name, onejsUi }) {
    if (onejsUi === undefined) return
    const has = (await version()).onejsUi
    if (has === undefined || older(has, onejsUi)) throw new Error(`OJPlay can't run ${name} yet, so nothing was added. The theme works in a Unity project today, and on OJPlay from its next engine version`)
}

/** The theme in a cart, or its demo as one. */
function addToCart(root, assets, pack, { name, onejsUi }, { demo, say, print }) {
    const { files, left, count, most } = filesForCart(root, assets, pack, { demo })
    const { kept, guide } = putInCart(root, assets, pack, files, { demo })
    // onejs-ui comes with the site's player; a cart installs it for its types.
    if (demo) init(root, { "onejs-ui": onejsUi ? `>=${onejsUi}` : "latest" })
    else ignoreLocally(root, ".oj\n")
    say(`${name} ${pack.version} is in this cart: ${pack.files.map((file) => file.path).join(", ")}, and its pictures in art/`)
    sayKept(kept, say)
    if (left > 0) say(`left out ${left} pictures that no source file names, since a cart takes ${most} pictures and sounds. Name one in the code and run this again to get it`)
    if (count > most) say(`this cart now has ${count} pictures and sounds, and the site takes ${most}: remove ${count - most}`)
    if (demo) {
        print(`${name}'s demo is a cart in this folder. To play it:`)
        print(`  ${ANYWHERE} run --headed`)
    } else {
        print(`${name} is in this cart. To use it, in the code:`)
        const ui = versionIn(path.join(root, "node_modules", "onejs-ui"))
        if (fs.existsSync(path.join(root, "package.json")) && (ui === null || older(ui, onejsUi))) print("  npm install --save-dev onejs-ui@latest      for its types")
        for (const file of pack.files) print(`  import "./${file.path.replace(/\.tsx?$/, "")}"`)
        print(`  import { loadFont, loadTexture } from "oj"`)
        print(`  import { GameScreen, ThemeProvider, setArtLoader } from "onejs-ui"`)
        print(`  const file = (name: string) => "art/" + name.split("/").pop()`)
        print(`  setArtLoader({ picture: (name) => loadTexture(file(name)) as any, font: (name) => loadFont(file(name)) as any })`)
        printAround(pack.slug, print)
    }
    print("The theme is for your own games and not to give away, so the cart's source has to be private: its first push makes it so, and the site refuses the theme's files in public source.")
    print("To make the pictures hard to copy out of the running game too, turn on Scrambled in the cart's Settings: that is your choice.")
    printGuide(guide && path.relative(root, guide).split(path.sep).join("/"), print)
    return 0
}

/** `ojplay theme list`. */
export async function listThemes({ cwd = process.cwd(), site: wantedSite, say = console.error, print = console.log } = {}) {
    const site = themesSite(wantedSite), spare = spareHome(unityProjectOf(cwd), cwd)
    const token = loginFor(site, spare)?.token
    let answer = await ask(site, "", { token })
    if (answer.status === 401) {
        forgetLogin(site, spare)
        answer = await ask(site, "")
    }
    if (answer.status !== 200) throw refusal(answer)
    for (const theme of answer.body.themes) print(`${theme.slug.padEnd(12)} ${theme.name} ${theme.version}`)
    if (answer.body.unlocked === undefined) say(`not logged in; ${ANYWHERE} theme add <theme> starts that`)
    else say(answer.body.unlocked ? "this machine can get them all" : "this machine's login has no OneJS purchase that still stands")
    return 0
}

/** `ojplay theme logout`: the site forgets the login, then this machine does. */
export async function logoutThemes({ cwd = process.cwd(), site: wantedSite, say = console.error } = {}) {
    const site = themesSite(wantedSite), spare = spareHome(unityProjectOf(cwd), cwd)
    const token = loginFor(site, spare)?.token
    forgetLogin(site, spare)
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
