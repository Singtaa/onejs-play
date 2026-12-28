#!/usr/bin/env node
/**
 * Playing a cart's buttons with a gamepad: cart/ has two rows of three. The stick and the D-pad move the focus, A submits
 * and B is Cancel, as in a Unity build, and only while the cart has the focus. Up to engine 1.18.0 the D-pad does nothing
 * and A gives a plain Button onNavigationSubmit but no onClick; the steps that ask for those say from which engine on. The cart runs in a frame, as on the site,
 * with a button beside it that takes the focus away. No test machine has a controller, so the frame's
 * Navigator.prototype.getGamepads answers with one made here, so the page's own rules stand before it as before a real
 * one. What a real one sends through USB or Bluetooth is not tried.
 *
 *   RUNTIME=1.18.0 node Tools/playtest/pad-ui/run.mjs      OJPLAY=<an ojplay folder>  GPU=1
 *
 * Exits 1 when a step went wrong, 3 when the cart or its focus never came up, else 0.
 */
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

/** The first engine in which the D-pad moves the focus and a submit is a click as well. */
export const DPAD_AND_CLICK = "1.19.0"

/** Each step: what the player does, and what the cart must show after it. `away` runs with the focus beside the cart, `since` only on that engine or a newer one. */
export const STEPS = [
    { what: "stick right moves one button on", pad: { axes: [1, 0, 0, 0] }, focus: "a2" },
    { what: "stick down moves a row down", pad: { axes: [0, 1, 0, 0] }, focus: "b2" },
    { what: "A submits the button once", pad: { button: 0 }, focus: "b2", submits: 1 },
    { what: "B is Cancel, once", pad: { button: 1 }, focus: "b2", cancels: 1 },
    { what: "stick left does nothing with the focus elsewhere", away: true, pad: { axes: [-1, 0, 0, 0] }, focus: "b2" },
    { what: "A does nothing with the focus elsewhere", away: true, pad: { button: 0 }, focus: "b2" },
    { what: "back in the cart the stick moves again", pad: { axes: [-1, 0, 0, 0] }, focus: "b1" },
    { what: "D-pad right moves one button on", since: DPAD_AND_CLICK, pad: { button: 15 }, focus: "b2" },
    { what: "D-pad up moves a row up", since: DPAD_AND_CLICK, pad: { button: 12 }, focus: "a2" },
]

/** Whether an engine has what came with `since`; a trial engine (9.9.x) has whatever it was built with, and is asked. */
const has = (engine, since) => since === undefined || engine.localeCompare(since, "en", { numeric: true }) >= 0
export const stepsFor = (engine) => STEPS.filter((s) => has(engine, s.since))

/** `seen`: for each step of this engine, { focus, submits, clicks, cancels, held } with the counts of that step alone. */
export function verdict(seen, engine) {
    const steps = stepsFor(engine), lines = steps.map((s, i) => {
        const r = seen[i], wrong = []
        if (r === undefined) return `FAIL ${s.what}: not run`
        if (r.focus !== s.focus) wrong.push(`the focus is on ${r.focus || "nothing"}, not ${s.focus}`)
        if (r.submits !== (s.submits ?? 0)) wrong.push(`${r.submits} submits, not ${s.submits ?? 0}`)
        if (has(engine, DPAD_AND_CLICK) && r.clicks !== (s.submits ?? 0)) wrong.push(`${r.clicks} clicks, not ${s.submits ?? 0}`)
        if (r.cancels !== (s.cancels ?? 0)) wrong.push(`${r.cancels} Cancels, not ${s.cancels ?? 0}`)
        if (r.held === !!s.away) wrong.push(s.away ? "input.gamepad still reads it" : "input.gamepad does not read it")
        return `${wrong.length ? "FAIL" : "ok  "} ${s.what}${wrong.length ? ": " + wrong.join("; ") : ""}`
    })
    const failed = lines.filter((l) => l.startsWith("FAIL")).length
    const later = STEPS.filter((s) => !steps.includes(s)).map((s) => `not asked of ${engine}: ${s.what} (from ${s.since})`)
    return { code: failed ? 1 : 0, lines: [...lines, ...later, failed ? `FAIL: ${failed} of ${steps.length}` : `PASS: ${steps.length} of ${steps.length}`] }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main()

async function main() {
    const RUNTIME = process.env.RUNTIME
    if (!RUNTIME) { console.error("usage: RUNTIME=<version> node Tools/playtest/pad-ui/run.mjs"); return 2 }
    const here = path.dirname(fileURLToPath(import.meta.url)), cli = path.join(process.env.OJPLAY ?? path.join(here, "../../../JSModules/onejs-play"), "cli")
    const from = (f) => import(pathToFileURL(path.join(cli, f)).href)
    const [{ build }, { ensureRuntime, serve, streamingFetcher }, { launch }] = [await from("game.mjs"), await from("local.mjs"), await from("chrome.mjs")]
    const SITE = "https://play.onejs.com", root = path.join(here, "cart"), sleep = (ms) => new Promise((r) => setTimeout(r, ms))
    const built = await build(root), runtime = await ensureRuntime(SITE, RUNTIME, (l) => console.error(l))
    const server = await serve({ runtime, root, manifest: { name: "Pad UI", runtime: RUNTIME }, bundle: () => built.code, site: "http://127.0.0.1:*" /* who may frame the cart */, fetchStreaming: streamingFetcher(SITE, RUNTIME) })
    const browser = await launch({ gpu: process.env.GPU === "1", window: [960, 540] })
    try {
        // A page of the same server with nothing of its own, so the frame can be read from here.
        await browser.navigate(new URL("/pad-ui-page", server.url).href)
        await browser.eval(`(() => { document.body.innerHTML = '<button id="beside">beside</button><iframe id="cart" allow="gamepad" style="width:900px;height:480px;border:0"></iframe>'
            document.getElementById("cart").src = ${JSON.stringify(server.url)} })()`)
        const cart = (js) => browser.eval(`document.getElementById("cart").contentWindow.eval(${JSON.stringify(js)})`)
        const until = async (js, s) => { for (let i = 0; i < s * 4; i++) { if (await cart(js).catch(() => false)) return true; await sleep(250) } return false }
        if (!await until("globalThis.padUi?.ready === true", 90)) { console.log("the cart never started: nothing was compared. The frame says: " + await cart("document.body.innerText").catch((e) => e.message)); return 3 }
        await cart(`(() => { const P = globalThis.__pad = { axes: [0, 0, 0, 0], buttons: Array(17).fill(0) }
            Object.defineProperty(Navigator.prototype, "getGamepads", { configurable: true, value: () => [{ index: 0, id: "Made by the check", connected: true, mapping: "standard", timestamp: performance.now(),
                axes: [...P.axes], buttons: P.buttons.map((value) => ({ value, pressed: value > 0.1, touched: value > 0 })) }, null, null, null] })
            // Unity counts a pad from the browser's event on.
            dispatchEvent(Object.assign(new Event("gamepadconnected"), { gamepad: navigator.getGamepads()[0] })) })()`)
        const focusIn = async (away) => { await browser.eval(away ? `document.getElementById("beside").focus()` : `document.getElementById("cart").focus()`); await sleep(400) }
        await focusIn(false)
        if (!await until(`globalThis.padUi.focus === "a1"`, 5)) { console.log("the first button never had the focus: nothing was compared"); return 3 }
        console.log("RENDERER " + await cart("String(CS.UnityEngine.SystemInfo.graphicsDeviceName) + ' / ' + String(CS.UnityEngine.SystemInfo.graphicsDeviceType)"))
        const read = () => cart("JSON.stringify({ focus: padUi.focus, clicks: padUi.clicks.length, submits: padUi.submits.length, cancels: padUi.cancels, pad: padUi.pad, has: document.hasFocus() })").then(JSON.parse)
        const seen = []
        let away = false
        for (const s of stepsFor(RUNTIME)) {
            if (away !== !!s.away) await focusIn(away = !!s.away)
            const before = await read()
            const { axes = [0, 0, 0, 0], button = -1 } = s.pad
            await cart(`(() => { __pad.axes = ${JSON.stringify(axes)}; __pad.held = ${button}; if (${button} >= 0) __pad.buttons[${button}] = 1 })()`)
            // Shorter than the half second after which a held stick moves on by itself.
            await sleep(250)
            const during = await read()
            await cart("(() => { __pad.axes = [0, 0, 0, 0]; __pad.buttons.fill(0) })()")
            await sleep(350)
            const after = await read()
            if (process.env.VERBOSE) console.log(JSON.stringify({ step: s.what, before, during, after }))
            const pushed = during.pad !== null && (button === 0 ? during.pad.a : axes[0] !== 0 ? Math.abs(during.pad.x) > 0.5 : !s.away)
            seen.push({ focus: after.focus, submits: after.submits - before.submits, clicks: after.clicks - before.clicks, cancels: after.cancels - before.cancels, held: pushed })
        }
        const { code, lines } = verdict(seen, RUNTIME)
        for (const l of lines) console.log(l)
        return code
    } finally { await browser.close(); server.close() }
}
