/**
 * A worker that builds a tiled nav's tiles: the same Recast, from the same module, given the same inputs, so a tile is
 * the same bytes as one built on the main thread (`__tests__/nav-threads.test.ts`). Bundled with the glue into
 * `assets/@ojplay/wasm/recast-tiles-<version>-<hash>.js` by `scripts/build-nav-worker.mjs`; `threads.ts` runs it.
 *
 * In:  { t: "init", module }  the compiled Recast module (WebAssembly.Module), first
 *      { t: "nav", nav, config }  a nav's config (rcConfigFields)
 *      { t: "drop", nav }
 *      { t: "tile", nav, job, x, z, maxPolys, verts, tris, bmin, bmax, solids, areas }
 * Out: { t: "ready" } | { t: "tile", job, bytes: Uint8Array | null } | { t: "tile", job, error } | { t: "failed", error }
 */

import * as R from "./recast.vendor.js"
import { buildNavTile, rcConfigFrom, type RcConfigFields } from "./nav"

declare const self: { onmessage: ((e: { data: any }) => void) | null, postMessage(m: unknown, transfer?: unknown[]): void }
declare const WebAssembly: { instantiate(m: unknown, imports: unknown): Promise<unknown> }

const configs = new Map<number, any>()
let ctx: any = null
let started: Promise<void> | null = null

function handle(m: any): void {
    if (m.t === "nav") {
        configs.set(m.nav, rcConfigFrom(R as any, m.config as RcConfigFields))
    } else if (m.t === "drop") {
        const c = configs.get(m.nav)
        if (c !== undefined) R.Raw.destroy(c)
        configs.delete(m.nav)
    } else if (m.t === "tile") {
        try {
            const config = configs.get(m.nav)
            if (config === undefined) throw new Error(`no nav ${m.nav} here`)
            const data = buildNavTile(R as any, ctx, config, m.verts, m.tris, m.bmin, m.bmax, m.solids, m.areas, { x: m.x, z: m.z, maxPolys: m.maxPolys })
            if (data === null) { self.postMessage({ t: "tile", job: m.job, bytes: null }); return }
            const bytes: Uint8Array = data.toTypedArray()
            data.destroy()
            self.postMessage({ t: "tile", job: m.job, bytes }, [bytes.buffer])
        } catch (e) {
            self.postMessage({ t: "tile", job: m.job, error: e instanceof Error ? e.message : String(e) })
        }
    }
}

self.onmessage = (e) => {
    const m = e.data
    if (m.t === "init") {
        started = (async () => {
            await R.init((() => R.recastFactory({
                instantiateWasm(imports, receive) {
                    WebAssembly.instantiate(m.module, imports).then((instance) => receive(instance as { exports: unknown }), (err) => self.postMessage({ t: "failed", error: String(err) }))
                    return {}
                },
            })) as any)
            ctx = new R.RecastBuildContext()
        })()
        started.then(() => self.postMessage({ t: "ready" }), (err) => self.postMessage({ t: "failed", error: err instanceof Error ? err.message : String(err) }))
        return
    }
    // In order: every message after init waits on the same start, and promise callbacks run in the order they were attached.
    if (started === null) { self.postMessage({ t: "failed", error: "a message before init" }); return }
    started.then(() => handle(m), () => {})
}
