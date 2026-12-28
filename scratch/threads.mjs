// Page and two frames: who stands still while one frame works 500 ms, and whose saves each frame sees.
// node threads.mjs <onejs-play folder>
import http from "node:http"
import path from "node:path"
import { pathToFileURL } from "node:url"
const { launch } = await import(pathToFileURL(path.join(process.argv[2], "cli/chrome.mjs")).href)
const DIP = { "document-isolation-policy": "isolate-and-credentialless" }
const TICK = `let last = performance.now(); globalThis.worst = 0; setInterval(() => { const n = performance.now(); worst = Math.max(worst, n - last); last = n }, 4)
addEventListener("message", (e) => { if (e.data === "work") { const t = performance.now(); while (performance.now() - t < 500); }
  if (e.data === "reset") { worst = 0; last = performance.now() }
  if (e.data === "tell") (parent === window ? window : parent).postMessage({ who: location.search, worst, coi: crossOriginIsolated, saved: localStorage.getItem("save") }, "*") })`
const frame = http.createServer((q, s) => { const u = new URL(q.url, "http://x"); s.writeHead(200, { "content-type": "text/html", ...(u.searchParams.has("apart") ? DIP : {}) }); s.end(`<script>${u.searchParams.has("write") ? 'localStorage.setItem("save", "kept");' : ""}${TICK}</script>${u.searchParams.has("write") ? "" : u.pathname === "/page" ? HOLD("") : ""}`) })
const HOLD = (base) => `<iframe name=a src="${base}/f?plain"></iframe><iframe name=b src="${base}/f?apart"></iframe>
<script>globalThis.heard = {}; addEventListener("message", (e) => { if (e.data.who) heard[e.data.who] = e.data })</script>`
let base = ""
const page = (headers) => http.createServer((q, s) => { s.writeHead(200, { "content-type": "text/html", ...headers }); s.end(`<script>${TICK}</script>${HOLD(base)}`) })
const listen = (s) => new Promise((r) => s.listen(0, "127.0.0.1", () => r(s.address().port)))
const p1 = await listen(frame); base = `http://127.0.0.1:${p1}`
const plain = page({}), dip = page(DIP), oac = page({ "origin-agent-cluster": "?1" })
const ways = { "same origin, as today": `${base}/page`, "other port, no header": `http://127.0.0.1:${await listen(plain)}/`, "other port, isolated": `http://127.0.0.1:${await listen(dip)}/`, "other port, origin-agent-cluster": `http://127.0.0.1:${await listen(oac)}/` }
ways["localhost (another site)"] = ways["other port, no header"].replace("127.0.0.1", "localhost")
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const b = await launch({ window: [500, 300] })
let bad = 0
try {
    await b.navigate(`${base}/f?write`); await sleep(500)
    for (const [name, url] of Object.entries(ways)) {
        await b.navigate(url); await sleep(1500)
        const out = []
        for (const works of [0, 1]) {
            await b.eval(`worst = 0; last = performance.now(); frames[0].postMessage("reset", "*"); frames[1].postMessage("reset", "*")`); await sleep(300)
            await b.eval(`frames[${works}].postMessage("work", "*")`); await sleep(900)
            await b.eval(`heard = {}; frames[0].postMessage("tell", "*"); frames[1].postMessage("tell", "*")`); await sleep(300)
            const r = JSON.parse(await b.eval(`JSON.stringify({ page: worst, a: heard["?plain"], b: heard["?apart"] })`))
            out.push(`${works ? "isolated" : "plain"} frame works: page ${r.page.toFixed(0)} ms, other frame ${(works ? r.a : r.b).worst.toFixed(0)} ms, worker ${(works ? r.b : r.a).worst.toFixed(0)} ms, saves ${r.a.saved}/${r.b.saved}, isolated ${r.a.coi}/${r.b.coi}`)
            if ((works ? r.b : r.a).worst < 450) bad++
        }
        console.log(name + "\n  " + out.join("\n  "))
    }
} finally { await b.close(); process.exitCode = bad ? 3 : 0; for (const s of [frame, plain, dip, oac]) { s.closeAllConnections(); s.close() } }
