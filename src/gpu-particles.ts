/**
 * A simulation pass: a game's own particles, simulated and drawn on the
 * graphics card, as `scene.gpuParticles` makes one. OneJS's ModelBridge holds the
 * pass (ModelBridge.SimPass.cs) and its page draws it on Unity's own WebGPU
 * device (Plugins/WebGL/OneJSSimPass.jslib); this is the half a cart holds,
 * which refuses what the bridge could not make before asking it.
 */
import { bridgeCall } from "./bridge-call"

/** What `scene.gpuParticles` is made from. Every size is fixed for the pass's life. */
export interface GpuParticlesOptions {
    /**
     * One WGSL source with three entry points: `@compute fn simulate`,
     * `@vertex fn vs` and `@fragment fn fs`. Its bindings, all in group 0:
     *
     * - `@binding(0)` your uniform block, `uniformBytes` long, for all three.
     * - `@binding(1)` the pool, `slots * stride` bytes, zeroed when made:
     *   `var<storage, read_write>` in `simulate`, and a second declaration of
     *   it as `var<storage, read>` in `vs`. WGSL lets one binding have two
     *   declarations when no entry point reaches both.
     * - `@binding(2)` the scene's depth, `texture_2d<f32>`, for `fs`: its red
     *   channel is metres from the eye along the pixel's ray, the camera's far
     *   distance where nothing opaque was drawn. Read it with
     *   `textureLoad(depth, vec2i(position.xy), 0)`; it is the size of what
     *   the pass draws into, and its rows run the same way.
     * - `@binding(3)` `struct Target { size: vec2f, yDown: f32, far: f32 }`,
     *   written by oj each frame for `vs` and `fs`: the picture's size in
     *   pixels, 1 when its first row is the top of the screen, and the
     *   camera's far distance. WebGPU puts clip y = +1 on the first row, so
     *   `vs` flips it where yDown is 0, as it is for the scene's picture:
     *   `if (view.yDown < 0.5) { clip.y = -clip.y; }`. Name the variable
     *   anything but `target`, a reserved word in WGSL.
     */
    wgsl: string
    /** How many particles the pool holds, each `stride` bytes. The pool is at most 32 MiB. */
    slots: number
    /** Bytes a particle, a multiple of 4. */
    stride: number
    /** Bytes in the uniform block `step` writes, a multiple of 16, up to 16384. */
    uniformBytes: number
}

/**
 * A game's particles on the graphics card. `step` writes the uniform block and
 * runs `simulate` over `groups` workgroups; every frame the pass draws
 * `instances` instances of a four-vertex triangle strip, `vs` reading the pool,
 * blended premultiplied (one, one minus source alpha) into the scene's picture
 * after the opaques and before any program that reads `scene.texture`, such as
 * a colour grade. It draws nothing until a program reads `scene.texture`.
 *
 *     const pass = scene.gpuParticles({ wgsl, slots: 40960, stride: 48, uniformBytes: 480 })
 *     pass.ready.catch(() => useMeshEffect())
 *     everyStep(() => pass.step(block, 640))
 *
 * WebGPU only: on a page drawing with WebGL 2, or outside the browser, `ready`
 * rejects saying so and every other call does nothing, so a game draws its
 * fallback instead.
 */
export interface GpuParticles {
    /** Resolves when the pass compiled and will draw; rejects with the reason it never will, a compile error included. */
    readonly ready: Promise<void>
    /** Why the pass cannot run, or "" while it can (or is still compiling). */
    readonly error: string
    /** The pool's size in particles, as made. */
    readonly slots: number
    /** How many instances each frame's draw makes, `slots` until set; 0 draws nothing. */
    instances: number
    /**
     * Writes `uniforms` (exactly `uniformBytes`, any 32-bit typed array, sent
     * bit for bit) and runs `simulate` over `groups` workgroups, in the order
     * steps are taken, each on its own uniforms. `groups` 0 only writes the
     * uniforms: a held frame's camera, with the pool left as it is. The next
     * draw reads the last uniforms written.
     */
    step(uniforms: Float32Array | Uint32Array | Int32Array, groups: number): void
    /** Zeroes `count` slots from `from`, or the whole pool. */
    clear(from?: number, count?: number): void
    /** The pool's bytes for `count` slots from `from`, once, for counters or a check: never each frame. */
    read(from: number, count: number): Promise<ArrayBuffer>
    /** Frees it. Its scene going frees it too. */
    dispose(): void
}

/** The most a pass's pool may hold, and its uniform block. */
export const PARTICLE_POOL_BYTES = 32 * 1024 * 1024
export const PARTICLE_UNIFORM_BYTES = 16384
/** WebGPU's least maxComputeWorkgroupsPerDimension. */
const MAX_GROUPS = 65535

function whole(v: unknown, what: string, from: number, to: number, unit = ""): number {
    if (typeof v !== "number" || !Number.isInteger(v) || v < from || v > to) throw new Error(`[oj] scene.gpuParticles: ${what} is ${v}, and is a whole number${unit} from ${from} to ${to}`)
    return v
}

/** A 32-bit typed array's words as their int32 bit patterns, as OneJS's BufferBits reads them. */
function toBits(data: Float32Array | Uint32Array | Int32Array): string {
    return Array.prototype.join.call(new Int32Array(data.buffer, data.byteOffset, data.length), ",")
}

/** The bytes `bits` spells, as OneJS's BufferBits writes them. */
export function fromBits(bits: string): ArrayBuffer {
    if (bits === "") return new ArrayBuffer(0)
    return Int32Array.from(bits.split(","), Number).buffer
}

/**
 * The pass `o` makes on bridge `b`, or one that says why it cannot run. `alive`
 * is false once the scene that made it is gone, which freed it on the bridge.
 */
export function makeGpuParticles(b: any, o: GpuParticlesOptions, alive: () => boolean): GpuParticles {
    if (typeof o?.wgsl !== "string" || o.wgsl.trim() === "") throw new Error("[oj] scene.gpuParticles: wgsl is the pass's WGSL source, with simulate, vs and fs")
    const stride = whole(o.stride, "stride", 4, 2048, " of bytes")
    if (stride % 4 !== 0) throw new Error(`[oj] scene.gpuParticles: stride is ${stride}, and is a multiple of 4 bytes`)
    const slots = whole(o.slots, "slots", 1, PARTICLE_POOL_BYTES)
    if (slots * stride > PARTICLE_POOL_BYTES) throw new Error(`[oj] scene.gpuParticles: ${slots} slots of ${stride} bytes is ${slots * stride} bytes, over the 32 MiB a pass may hold`)
    const uniformBytes = whole(o.uniformBytes, "uniformBytes", 16, PARTICLE_UNIFORM_BYTES)
    if (uniformBytes % 16 !== 0) throw new Error(`[oj] scene.gpuParticles: uniformBytes is ${uniformBytes}, and is a multiple of 16`)

    const id: number = bridgeCall(b, "CreateSimPass", () => Number(b.CreateSimPass(o.wgsl, slots, stride, uniformBytes)), () => 0)
    let error = id > 0 ? "" : "[oj] scene.gpuParticles needs a newer OneJS: this host's ModelBridge has no particles on the graphics card."
    let gone = false
    let instances = slots
    const ready: Promise<void> = id > 0
        ? Promise.resolve(b.SimPassReady(id)).then((why: string) => {
            if (why !== "") {
                error = why
                throw new Error(`[oj] scene.gpuParticles: ${why}`)
            }
        })
        : Promise.reject(new Error(error))
    // A game that never asks still gets its fallback from `error`; an unread rejection is not a fault.
    ready.catch(() => {})

    const live = (): boolean => {
        if (gone || !alive()) throw new Error("[oj] these gpuParticles were disposed")
        return error === ""
    }
    const range = (from: number, count: number): [number, number] => {
        whole(from, "from", 0, slots - 1)
        whole(count, "count", 1, slots)
        if (from + count > slots) throw new Error(`[oj] gpuParticles: slots ${from} to ${from + count - 1} run past its ${slots} slots`)
        return [from * stride, count * stride]
    }

    return {
        ready,
        get error() { return error },
        slots,
        get instances() { return instances },
        set instances(n: number) {
            const can = live()
            if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > slots) throw new Error(`[oj] gpuParticles: instances is ${n}, and is a whole number from 0 to its ${slots} slots`)
            instances = n
            if (can) b.SetSimPassInstances(id, n)
        },
        step(uniforms, groups) {
            const can = live()
            if (!(uniforms instanceof Float32Array || uniforms instanceof Uint32Array || uniforms instanceof Int32Array) || uniforms.byteLength !== uniformBytes) {
                throw new Error(`[oj] gpuParticles: step's uniforms are ${uniformBytes} bytes, a Float32Array, Uint32Array or Int32Array of ${uniformBytes / 4}`)
            }
            if (typeof groups !== "number" || !Number.isInteger(groups) || groups < 0 || groups > MAX_GROUPS) throw new Error(`[oj] gpuParticles: groups is ${groups}, and is a whole number from 0 to ${MAX_GROUPS}`)
            if (can) b.StepSimPass(id, toBits(uniforms), groups)
        },
        clear(from?: number, count?: number) {
            const can = live()
            const [at, bytes] = from === undefined && count === undefined ? [0, slots * stride] : range(from ?? 0, count ?? slots - (from ?? 0))
            if (can) b.ClearSimPass(id, at, bytes)
        },
        read(from, count) {
            let can: boolean
            let at: number, bytes: number
            try {
                can = live()
                ;[at, bytes] = range(from, count)
            } catch (e) {
                return Promise.reject(e)
            }
            if (!can) return Promise.reject(new Error(error.startsWith("[oj]") ? error : `[oj] gpuParticles: ${error}`))
            return Promise.resolve(b.ReadSimPass(id, at, bytes)).then((bits: string) => {
                if (bits.startsWith("!")) throw new Error(`[oj] gpuParticles: ${bits.slice(1)}`)
                return fromBits(bits)
            })
        },
        dispose() {
            if (gone) return
            gone = true
            if (id > 0 && alive()) b.DestroySimPass(id)
        },
    }
}
