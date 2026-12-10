// node scripts/nav-bench.mjs [--rounds 7] [--near 20000] [--ways 3000]
// What a nav's queries cost a call, through oj's own nav.path and nav.nearest: a solo nav over PrimoEden Win 004's
// ground (tools/perf/nav-glue.ts, 9 Dec 2026: 128 m of gentle hills at 1 m, a lattice of 3 m holes to path round),
// asked its seeded 4096 points and 1024 pairs. Per-call medians over the rounds, after two warm rounds. Run it on two
// commits to compare them; it prints a JSON line last for that.
import { build } from "esbuild"
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { makeTemp } from "../cli/temp.mjs"

const root = path.resolve(import.meta.dirname, "..")
const argv = process.argv.slice(2)
const flag = (n, d) => { const i = argv.indexOf(`--${n}`); return i < 0 ? d : Number(argv[i + 1]) }
const ROUNDS = flag("rounds", 7), NEAR = flag("near", 20000), WAYS = flag("ways", 3000)

const dir = makeTemp("oj-nav-bench-")
try {
    const out = path.join(dir, "nav.mjs")
    await build({
        stdin: { contents: `export { buildNav } from "./src/nav/nav"; export { setWasmModule } from "./src/wasm"; export { RECAST_VERSION } from "./src/nav/recast.version"`, resolveDir: root, loader: "ts" },
        bundle: true, platform: "node", format: "esm", outfile: out, logLevel: "error",
    })
    const { buildNav, setWasmModule, RECAST_VERSION } = await import(out)
    setWasmModule("recast", await WebAssembly.compile(fs.readFileSync(path.join(root, "assets/@ojplay/wasm", `recast-${RECAST_VERSION}.wasm`))))

    const S = 128, h = (x, z) => 2 * Math.sin(x / 7) * Math.cos(z / 9) + 0.5 * Math.sin(x / 3 + z / 5)
    const hole = (i, j) => i % 9 >= 3 && i % 9 < 6 && j % 9 >= 3 && j % 9 < 6 && (i * 7 + j * 3) % 4 !== 0
    const pos = [], idx = []
    for (let j = 0; j <= S; j++) for (let i = 0; i <= S; i++) pos.push(i, h(i, j), j)
    for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
        if (hole(i, j)) continue
        const a = j * (S + 1) + i, b = a + 1, c = a + S + 1, d = c + 1
        idx.push(a, c, b, b, c, d)
    }
    const nav = await buildNav(new Float32Array(pos), new Uint32Array(idx), { radius: 0.5, cell: 0.25 })

    let seed = 0x5eed
    const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
    const pt = () => { const x = 2 + rnd() * (S - 4), z = 2 + rnd() * (S - 4); return [x, h(x, z), z] }
    const pts = Array.from({ length: 4096 }, pt)
    const pairs = Array.from({ length: 1024 }, () => { const a = pt(); const ang = rnd() * 6.283, r = 5 + rnd() * 55; const x = Math.min(S - 2, Math.max(2, a[0] + Math.cos(ang) * r)), z = Math.min(S - 2, Math.max(2, a[2] + Math.sin(ang) * r)); return [a, [x, h(x, z), z]] })

    // Every answer, hashed: two commits that give the same answers print the same hash.
    let found = 0, corners = 0
    const answers = createHash("sha256")
    for (const p of pts) { const q = nav.nearest(p); if (q !== null) found++; answers.update(JSON.stringify(q)) }
    for (const [a, b] of pairs) { const w = nav.path(a, b); corners += w.length; answers.update(JSON.stringify(w)) }
    const hash = answers.digest("hex").slice(0, 16)
    const near = () => { let s = 0; for (let i = 0; i < NEAR; i++) s += nav.nearest(pts[i & 4095]) === null ? 0 : 1; return s }
    const ways = () => { let s = 0; for (let i = 0; i < WAYS; i++) { const [a, b] = pairs[i & 1023]; s += nav.path(a, b).length } return s }
    const time = (f, n) => { const t = performance.now(); f(); return 1000 * (performance.now() - t) / n }
    for (let w = 0; w < 2; w++) { near(); ways() }
    const res = { nearest: [], path: [] }
    for (let r = 0; r < ROUNDS; r++) { res.nearest.push(time(near, NEAR)); res.path.push(time(ways, WAYS)) }
    nav.dispose()
    const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1]
    console.log(`navmesh ${S} m, ${idx.length / 3} tris; ${found} of ${pts.length} points on the floor, ${(corners / pairs.length).toFixed(2)} corners a way; answers ${hash}`)
    for (const k of ["nearest", "path"]) console.log(`nav.${k.padEnd(8)} ${med(res[k]).toFixed(2)} us a call (${res[k].map((v) => v.toFixed(2)).join(" ")})`)
    console.log(JSON.stringify({ node: process.version, rounds: ROUNDS, found, corners, answers: hash, med: { nearest: med(res.nearest), path: med(res.path) } }))
} finally {
    fs.rmSync(dir, { recursive: true, force: true })
}
