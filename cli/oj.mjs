#!/usr/bin/env node
/**
 * ojplay: an OJPlay cart from the terminal.
 *
 *   ojplay add <address>    use another cart in this one; in an empty folder, start a cart that uses it
 *   ojplay update           move the carts this one uses to their newest versions
 *   ojplay remove <address> stop using a cart
 *   ojplay init             the local tooling files a clone needs (package.json, tsconfig, types), gitignored
 *   ojplay build            bundle the cart the way the site does; errors as file:line:col
 *   ojplay typecheck        tsc --noEmit against the same oj the site builds with
 *   ojplay run              build, then run the cart in the real container in a local Chrome
 *   ojplay test <script>    run, then drive the cart from a script that reads, clicks and asserts
 *   ojplay bake [script]    run, and write the light files the cart's scene.bake(name) calls baked here
 *   ojplay status           what the site is running: head, live, why they differ, and each branch's preview
 *   ojplay list             every cart on the account
 *   ojplay push             git push the branch the clone is on with OJ_TOKEN: main goes live, any other becomes a preview;
 *                           fail if the tip did not build or nothing was committed;
 *                           the first push of a cart made here makes it on the site
 *   ojplay new <name>       start a cart on this machine: the starter in a new git repository
 *   ojplay clone <address>  clone a cart so that git pull and push work in it with OJ_TOKEN or a login
 *   ojplay fork <cart> [name]  copy somebody's cart to this account, history and credit kept, and clone it
 *   ojplay settings [cart]  make one of this account's carts more private (--private, --unlisted, --source-private)
 *   ojplay login            print a link; once the person presses Allow, this machine can push
 *   ojplay logout           forget that login, here and on the site
 *   ojplay runtime          fetch the container the site serves into the local cache
 *
 * Every command reads the cart in the current folder, or --root <dir>.
 */
import fs from "node:fs"
import path from "node:path"
import { build, typecheck } from "./game.mjs"
import { cloneSource, currentBranch, describeBranchPush, describePush, describeStatus, firstPushOnly, following, git, mine, sidOf, siteOrigin, status, tipOf, token, tokenOf, uncommitted, version } from "./site.mjs"
import { cloneCart, login, logout } from "./login.mjs"
import { firstPush, newCart } from "./new.mjs"
import { forkCart } from "./fork.mjs"
import { cartSettings } from "./settings.mjs"
import { ensureRuntime, runtimeDir } from "./local.mjs"
import { start, stop, watch, runScript, loadScript } from "./run.mjs"
import { keepRecorded, sendSets } from "./pipelines.mjs"
import { Closing } from "./closing.mjs"
import { bake } from "./bake.mjs"
import { describeRowProblems } from "./rows.mjs"
import { init } from "./init.mjs"
import { filterProcess, prePush, setupStore } from "./store.mjs"
import { initUnity, npm, undoUnity } from "./unity.mjs"
import { buildUnity, UsageError } from "./unity-build.mjs"
import { add, fetchUsed, placeOf, remove, syncTypes, update } from "./carts.mjs"
import { handOff, updateNotice } from "./global.mjs"
import { BIN, COMMAND, PACKAGE } from "../build/command.mjs"
import { meant, parse } from "./args.mjs"

const OWN_VERSION = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "package.json"), "utf8")).version

const HELP = `usage: ${COMMAND} <command> [options]

  add <@handle/name>    use another cart in this one: oj.json gets its newest version, and its
                          source and art are fetched into .oj/carts. In an empty folder, starts
                          a cart there that uses it. With no address, fetches what oj.json lists
  update [@handle/name] move the carts this one uses to their newest version in the same major
                          (--major: their newest of all)
  remove <@handle/name> stop using a cart, and say which files still import it

  init                  write package.json, tsconfig.json and env.d.ts and ignore them (.gitignore,
                          or .git/info/exclude in a clone); run npm install after
                          --unity         in a clone at Assets/<Name>/~ of a Unity project with OneJS:
                                          make it a JSRunner project, install and build it
                          --from-unity    in a cart moved from Assets/<Name>/~ to a Unity project's
                                          root: take out what --unity put in it (a file changed
                                          since is left and listed), then init
  build                 bundle the cart as the site does, to .oj/bundle.js (--out <file>)
                          --unity --out <dir>  for OneJS, when the cart is at a Unity project's
                                          root: app.js.txt, its map, app.sl.json and files.json
                                          in <dir> (--watch rebuilds on save; --production
                                          for a player)
  typecheck             tsc --noEmit
  run                   run the cart in the site's container in a local Chrome; exits 1 on a
                          console error
                          --headed        a window you can watch, kept open until Ctrl-C
                          --watch         rebuild and swap the cart in on every change
                          --for <s>       headless: seconds to run before the screenshot (default 5)
                          --shot <file>   where the screenshot goes (default .oj/run.png)
                          --window <w,h>  browser size in CSS pixels (default 960,540)
                          --gpu           headless on the machine's GPU instead of the software
                                          rasteriser: for how fast 3D runs, not for pixels
  test [script.mjs]     run, then call the script's default export with the cart (with no
                          script, let it run --for seconds, default 2); fails on a console error,
                          an asset the site would not serve, or a row whose controls are out of
                          line or crowded
                          --headed, --window, --for, --gpu as above; with no --window, the
                          size the script exports as export const window = [w, h]
  bake [script.mjs]     run the cart on this machine's GPU (with a script, drive it first, as test
                          does), wait for every scene.bake(name) to end, and write each light file
                          baked here into the cart; print each name, its size and how long it took.
                          Exits 0 when every file was written or already current, 1 when one failed
                          or had not finished within --for seconds (default 60), 3 when the cart
                          named no light file in its first 5 s
                          --headed, --window as above
  status                main's build, its tip, why they differ, and each cart with what it runs
                          and who can play it (--sid <id>; --json for scripts)
  list                  every cart on the account, a repo's carts each on a line (--json)
  login                 print a ${siteOrigin()} link; once the person presses Allow there,
                          this machine can create, edit and push (--no-wait prints and exits,
                          then login --wait <code> collects; --name names the device)
  logout                forget the login, here and on the site
  push                  git push the branch you are on: every cart that follows it moves to
                          the new build. A branch other than main with no cart gets one,
                          Unlisted, with an address of its own. Exits 1 if the tip failed to
                          build, or if nothing was pushed because the changes are not
                          committed. The first push of a cart made with new makes its repo
                          on the site, after a login if there is none, and its first cart,
                          on main: Public, or Unlisted with --unlisted. --private: only you
                          can play it or see its code (a private repo, its cart Private).
                          Both choose only on that first push; settings makes a cart more
                          private later
  new <name>            start a cart in ./<name>: the starter, a git repository and init's
                          tooling, on this machine only, with no account or network
  clone <cart> [dir]    clone @handle/name, a sid or a clone URL; git pull and push then
                          work in it with OJ_TOKEN set or after login, and no token is stored
  fork <cart> [name]    copy @handle/name or a sid to your account, as [name] or under its own
                          name, and clone the copy into ./<its name>: its history starts from
                          the source's and its page credits the source, which copying the
                          files does not. Public as the source is, unless --private: only
                          you can play the copy or see its code, from the start. Needs a login
  settings [cart]       make one of this account's carts more private. --private: only you
                          can play it or see its code (Private, its source private).
                          --unlisted: anyone with the link can play it, and it is off the
                          lists. --source-private: only you see its code, and who can play
                          it stays as it is. [cart] is @handle/name, a sid or a URL (default:
                          this folder's cart); with no flag it says how the cart stands.
                          Never more public: its owner does that in its Settings on the
                          site. Needs a login

  A file of an image, sound, font or model type that is 1 MB or more leaves git: init and clone
  make ${BIN} this clone's git filter and pre-push hook, so git add commits a pointer, git push
  sends the bytes first, and a checkout puts the real file back (filter-process and pre-push
  are what git runs for that)
  runtime               fetch the container into ~/.onejs-play (--runtime <version>)

  --root <dir>          the cart folder (default: the current folder)
  --runtime <version>   run against a specific container version
  --site <origin>       the site (default ${siteOrigin()}; also OJ_SITE)

OJ_TOKEN  an access token from ${siteOrigin()}/manage/tokens, used instead of ${COMMAND} login's
OJ_CHROME the browser binary, when it is not in the usual place

Inside a cart with its own ${PACKAGE} in node_modules, ${BIN} runs that copy, so the version matches the cart.
A flag that copy does not know is refused before it runs, with the update that brings it.
${BIN} ${OWN_VERSION}
`

/** What git runs, set up by init (cli/store.mjs); never typed. */
const GIT_RUNS = ["filter-process", "pre-push"]

const COMMANDS = ["init", "add", "update", "remove", "build", "typecheck", "run", "test", "bake", "list", "status", "push", "new", "clone", "fork", "settings", "login", "logout", "runtime", "help", ...GIT_RUNS]

const say = (line) => console.error(`[${BIN}] ${line}`)

/**
 * Closes a run: keeps the pipelines it recorded, then Chrome and the server,
 * and says the closing line when a step was slow or did not finish. The exit
 * code stays the run's own verdict; the sweep fails a run whose close hung.
 */
async function closeRun(game, { record }) {
    const closing = new Closing()
    if (record) await closing.stepAsync("record", () => keepRecorded(game))
    await stop(game, closing)
    // What drawing cost, for every run: whether software drawing starves the machine is read from it (Tachi 1cf6bc60).
    if (game.browser.cost !== null) say(game.browser.cost)
    const line = closing.line()
    if (line !== null) say(line)
}

async function main() {
    const { command, args, flags } = parse(process.argv.slice(2))
    if (flags.version === true) {
        console.log(OWN_VERSION)
        return 0
    }
    // Before anything runs: `push --help` used to push, and `init --help` wrote files.
    if (flags.help === true || command === "help") {
        process.stdout.write(HELP)
        return 0
    }
    if (command !== undefined && !COMMANDS.includes(command)) {
        throw new Error(`unknown command ${command}${meant(command, COMMANDS, "")}. ${COMMAND} help lists them.`)
    }
    const opening = flags.public === true ? "--public" : flags["source-public"] === true ? "--source-public" : null
    if (opening !== null && command !== "settings") throw new Error(`${opening} is not a flag of ${command ?? COMMAND}`)
    if (flags["source-private"] === true && command !== "settings") throw new Error(`--source-private is a flag of ${COMMAND} settings, not of ${command ?? COMMAND}`)
    if (flags.site) process.env.OJ_SITE = String(flags.site)
    const root = path.resolve(flags.root ? String(flags.root) : ".")
    const size = flags.window ? String(flags.window).split(",").map(Number) : undefined

    // What oj.json uses and .oj/carts lacks (a fresh clone, or an edit by
    // hand), fetched before anything builds it.
    if (["build", "typecheck", "run", "test", "bake"].includes(command) && placeOf(root) === "cart") {
        const fetched = await fetchUsed(root)
        if (fetched.length > 0) {
            say(`fetched ${fetched.join(", ")} into .oj/carts`)
            syncTypes(root)
        }
    }

    switch (command) {
        case "init": {
            if (flags.unity && flags["from-unity"]) throw new Error("--unity makes a cart a JSRunner project in Assets/<Name>/~ and --from-unity undoes that at the project root: one or the other.")
            if (flags["from-unity"]) {
                const undone = undoUnity(root)
                if (undone.lines.length === 0 && undone.left.length === 0) {
                    say("nothing of init --unity's is left here, so nothing was changed")
                    return 0
                }
                for (const line of undone.lines) say(line)
                for (const line of init(root)) say(line)
                syncTypes(root)
                if (undone.left.length > 0) say(`left, because they are not what init --unity wrote: ${undone.left.join(", ")}`)
                say("now: npm install")
                return 0
            }
            if (flags.unity) {
                const made = initUnity(root)
                say(`OneJS templates from ${made.onejs}`)
                for (const line of made.lines) say(line)
                const code = npm(root, ["install", "--no-audit", "--no-fund"]) || npm(root, ["run", "build"])
                if (code !== 0) return code
                say(`now drag ${made.prefab} into a scene`)
                return 0
            }
            for (const line of init(root)) say(line)
            for (const line of setupStore(root)) say(line)
            syncTypes(root)
            // init sets a cart up for tools; it does not write one.
            const hasCart = ["oj.json", "index.tsx", "index.ts", "index.js"].some((f) => fs.existsSync(path.join(root, f)))
            if (hasCart) say(`now: npm install, then ${COMMAND} run`)
            else say(`now: npm install. There is no cart here yet: clone one, make one with ${COMMAND} new "Name", or write index.tsx and oj.json (play.onejs.com/docs/writing-a-cart)`)
            return 0
        }
        case "add": {
            for (const line of await add(root, args[0], { say })) say(line)
            return 0
        }
        case "update": {
            const only = args[0] ?? (typeof flags.major === "string" ? flags.major : undefined)
            for (const line of await update(root, only, { major: flags.major !== undefined })) say(line)
            return 0
        }
        case "remove": {
            for (const line of await remove(root, args[0])) say(line)
            return 0
        }
        case "build": {
            if (flags.unity === true) {
                try {
                    return await buildUnity(root, {
                        out: typeof flags.out === "string" ? flags.out : undefined,
                        production: flags.production === true,
                        watch: flags.watch === true,
                    })
                } catch (error) {
                    if (!(error instanceof UsageError)) throw error
                    console.error(`[${BIN}] ${error.message}`)
                    return 2
                }
            }
            if (flags.production === true) throw new Error(`--production goes with build --unity, for a player.`)
            const built = await build(root)
            const out = path.resolve(root, flags.out ? String(flags.out) : ".oj/bundle.js")
            fs.mkdirSync(path.dirname(out), { recursive: true })
            fs.writeFileSync(out, built.code)
            for (const w of built.warnings) say(`warning: ${w}`)
            const shown = out.startsWith(root + path.sep) ? path.relative(root, out) : out
            say(`${built.entry} -> ${shown} (${(built.code.length / 1024).toFixed(1)} KB, ${built.files.length} files)`)
            return 0
        }
        case "typecheck":
            return typecheck(root)
        case "run": {
            const headed = flags.headed === true
            const game = await start(root, { headless: !headed, gpu: flags.gpu === true, window: size, runtime: flags.runtime && String(flags.runtime), say })
            // Each distinct line once: Unity repeats its AudioContext warning
            // on every frame until a gesture.
            const seen = new Set()
            const print = (line) => {
                if (seen.has(line.text)) return
                seen.add(line.text)
                console.log(`[browser:${line.level}] ${line.text}`)
            }
            for (const line of game.browser.console) print(line)
            game.browser.listeners.add(print)
            try {
                const ms = await game.ready()
                say(`cart started in ${ms} ms`)
                const unwatch = flags.watch ? watch(root, game, say) : () => {}
                if (headed || flags.watch) {
                    say("running; Ctrl-C to stop")
                    await new Promise((resolve) => { process.on("SIGINT", resolve); process.on("SIGTERM", resolve) })
                    unwatch()
                } else {
                    const seconds = Number(flags.for ?? 5)
                    await game.wait(seconds * 1000)
                    const shot = await game.shot(path.resolve(root, flags.shot ? String(flags.shot) : ".oj/run.png"))
                    say(`screenshot ${path.relative(root, shot)}`)
                    const text = await game.read()
                    if (text.length > 0) say(`on screen: ${JSON.stringify(text.slice(0, 12))}`)
                }
                if (game.errors.length > 0) {
                    say(`${game.errors.length} console error(s):`)
                    for (const e of game.errors.slice(0, 10)) console.error("  " + e)
                    return 1
                }
                return 0
            } finally {
                await closeRun(game, { record: true })
            }
        }
        case "test": {
            // No script is a smoke test: the cart starts, runs a moment, and
            // passes the same checks. It is what every example gets that has
            // no playtest of its own.
            const script = args[0]
            // Found before a browser starts, not after.
            if (script && !fs.existsSync(path.resolve(root, script))) throw new Error(`no test script at ${path.resolve(root, script)}`)
            // The size the script asks for, unless --window names one.
            const window = size ?? (script ? (await loadScript(script, root)).window : undefined)
            // A signal (Ctrl-C, or a harness giving up on a run) ends the run
            // through the same cleanup as a finish. The browser sits in its
            // own process group on Mac and Linux, so an oj that simply died
            // would leave it running.
            let signalled = null
            const interrupted = new Promise((resolve) => {
                const on = (signal) => { signalled = signal; resolve() }
                process.once("SIGINT", on)
                process.once("SIGTERM", on)
            })
            const game = await start(root, { headless: flags.headed !== true, gpu: flags.gpu === true, window, runtime: flags.runtime && String(flags.runtime), say })
            try {
                const play = (async () => {
                    const ms = await game.ready()
                    say(`cart started in ${ms} ms`)
                    if (script) await runScript(script, game)
                    else await game.wait(Number(flags.for ?? 2) * 1000)
                })()
                // Once the browser is closed under it, the script fails; that
                // failure is not the news.
                play.catch(() => {})
                if (signalled === null) await Promise.race([play, interrupted])
                if (signalled !== null) {
                    say(`interrupted by ${signalled}`)
                    return 1
                }
                if (game.errors.length > 0) {
                    say(`${game.errors.length} console error(s):`)
                    for (const e of game.errors.slice(0, 10)) console.error("  " + e)
                    return 1
                }
                // Checked for every game, as console errors are: a control out
                // of line with its row, or a value pressed against a track,
                // reads as a bug, and no script of a game's own would think to
                // look.
                const rows = await game.rowProblems()
                if (rows.length > 0) {
                    say(`${rows.length} row problem(s):`)
                    for (const line of describeRowProblems(rows)) console.error("  " + line)
                    return 1
                }
                say("passed")
                return 0
            } catch (error) {
                say(`failed: ${error.message}`)
                // What the page said last, since a cart that never started says why there or nowhere.
                const said = game.browser.console.slice(-5)
                if (said.length > 0) say(`the page's last console lines:\n${said.map((l) => `  ${l.level}: ${l.text.slice(0, 300)}`).join("\n")}`)
                const kept = game.browser.keep?.()
                if (kept) say(`chrome's own log is kept at ${kept}`)
                // A call that never answered: who was working while the page was not.
                if (/did not answer/.test(error.message)) {
                    const busy = await game.browser.busy?.()
                    if (busy !== undefined) say(busy)
                }
                try { say(`screenshot ${path.relative(root, await game.shot(path.resolve(root, ".oj/failed.png")))}`) } catch { /* the page may be gone */ }
                return 1
            } finally {
                await closeRun(game, { record: signalled === null })
            }
        }
        case "bake":
            return bake(root, {
                script: args[0],
                seconds: Number(flags.for ?? 60),
                say,
                options: { headless: flags.headed !== true, window: size, runtime: flags.runtime && String(flags.runtime) },
            })
        case "list": {
            const { handle, carts } = await mine(token(root))
            if (flags.json === true) {
                console.log(JSON.stringify({ handle, carts }, null, 2))
                return 0
            }
            const repos = new Set(carts.map((c) => c.sid)).size
            say(`${handle} has ${carts.length} cart${carts.length === 1 ? "" : "s"}${repos === carts.length ? "" : ` in ${repos} repo${repos === 1 ? "" : "s"}`}`)
            // The repo's sid, then who can play the cart, what it runs, and its address.
            for (const c of carts) {
                const ref = c.ref.kind === "commit" ? c.ref.name.slice(0, 12) : c.ref.name
                console.log(`${c.sid}  ${c.visibility.padEnd(8)}  ${c.ref.kind} ${ref}  ${c.address}${c.repoPublic ? "" : "  (private repo)"}`)
            }
            return 0
        }
        case "status": {
            const bearer = tokenOf(root)
            const sid = flags.sid ? String(flags.sid) : await sidOf(root, bearer)
            const s = await status(sid, { bearer })
            if (flags.json === true) console.log(JSON.stringify(s, null, 2))
            else for (const line of describeStatus(s)) console.log(line)
            return 0
        }
        case "push": {
            const first = await firstPush(root, { say, private: flags.private === true, visibility: flags.unlisted === true ? "unlisted" : undefined })
            if (first !== null) return first
            const bearer = token(root)
            const sid = flags.sid ? String(flags.sid) : await sidOf(root, bearer)
            const left = uncommitted(root)
            const before = await status(sid, { bearer })
            const refused = firstPushOnly(before, sid, { private: flags.private === true, unlisted: flags.unlisted === true })
            if (refused !== null) {
                say(refused)
                return 1
            }
            // The branch the clone is on: every cart following it moves, and a branch with none gets one.
            const branch = currentBranch(root) ?? "main"
            if (branch !== "main") {
                const tip = tipOf(root)
                const was = following(before, branch)[0]?.live ?? null
                const code = await git(["push", "origin", branch], { cwd: root, bearer })
                if (code !== 0) return code
                await sendSets({ root, site: siteOrigin(), sid, bearer, commit: tip })
                const said = describeBranchPush(branch, was, tip, await status(sid, { bearer }), left)
                for (const line of said.lines) say(line)
                return said.code
            }
            const { head } = before
            const code = await git(["push", "origin", "main"], { cwd: root, bearer })
            if (code !== 0) return code
            await sendSets({ root, site: siteOrigin(), sid, bearer, commit: tipOf(root) })
            const said = describePush(head, await status(sid, { bearer }), left)
            for (const line of said.lines) say(line)
            return said.code
        }
        case "new":
            return newCart(root, args.join(" ").trim(), { say })
        case "fork":
            return forkCart(root, args[0], args.slice(1).join(" ").trim(), { say, private: flags.private === true })
        case "settings":
            return cartSettings(root, args.join(" ").trim(), {
                say,
                sid: flags.sid ? String(flags.sid) : null,
                private: flags.private === true,
                unlisted: flags.unlisted === true,
                sourcePrivate: flags["source-private"] === true,
                opening,
            })
        case "clone": {
            const { url, dir } = cloneSource(args[0], args[1])
            const bearer = tokenOf(root)
            const code = await cloneCart(url, dir, { bearer })
            if (code !== 0) {
                if (!bearer) say(`a private repo needs a login first: ${COMMAND} login, or set OJ_TOKEN`)
                return code
            }
            for (const line of setupStore(dir)) say(line)
            say(`cloned into ${dir}; git pull and git push there use OJ_TOKEN when it is set, else this machine's login`)
            return 0
        }
        case "login":
            return login(root, {
                name: typeof flags.name === "string" ? flags.name : undefined,
                wait: flags["no-wait"] !== true,
                resume: flags.wait !== undefined,
                code: typeof flags.wait === "string" ? flags.wait : undefined,
            })
        case "logout":
            return logout(root)
        case "filter-process":
            return filterProcess({ cwd: root })
        case "pre-push": {
            const chunks = []
            for await (const chunk of process.stdin) chunks.push(chunk)
            return prePush(root, args[0], args[1], Buffer.concat(chunks).toString("utf8"))
        }
        case "runtime": {
            const v = flags.runtime ? String(flags.runtime) : (await version()).runtime
            await ensureRuntime(siteOrigin(), v, say)
            say(`runtime ${v} in ${runtimeDir(v)}`)
            return 0
        }
        default:
            process.stdout.write(HELP)
            return 1
    }
}

const rootArg = process.argv.findIndex((a) => a === "--root" || a.startsWith("--root="))
const rootValue = rootArg === -1 ? "." : process.argv[rootArg].startsWith("--root=") ? process.argv[rootArg].slice(7) : process.argv[rootArg + 1]
const startRoot = path.resolve(rootValue ?? ".")
// The global copy, typed bare at a terminal: the daily update line, and the
// hand-off to the cart's own copy. Neither for npx or a package.json script,
// which already run the copy they mean, nor for an agent reading the output.
const global = process.env.npm_command === undefined && process.env.OJPLAY_HANDED_OFF !== "1"
if (global && process.stderr.isTTY && !process.env.CI && process.env.OJPLAY_NO_UPDATE_CHECK === undefined) {
    const notice = updateNotice(OWN_VERSION)
    process.on("exit", notice.tell)
}
// What git runs is never handed off: the cart's own copy may predate it.
if (!global || GIT_RUNS.includes(process.argv[2]) || !await handOff(startRoot)) main().then((code) => process.exit(code), (error) => {
    console.error(error.lines ? error.lines.join("\n") : `[${BIN}] ${error.message}`)
    process.exit(1)
})
