// Metaballs: blobs that melt into each other, meshed afresh every frame by
// marching cubes (surface.ts) and drawn as one model of candy chrome, over a
// floor that reflects it (reflection.ts).
//
// The blobs: Jim Blinn, "A generalization of algebraic surface drawing", ACM
// Transactions on Graphics 1 (1982). The meshing: William Lorensen and Harvey
// Cline, "Marching cubes", SIGGRAPH 1987, with Paul Bourke's case table,
// paulbourke.net/geometry/polygonise. The floor: the planar reflection of the
// fixed-function era, the scene drawn again mirrored through the floor's
// plane and seen through it (Mark Kilgard, "Improving Shadows and Reflections
// via the Stencil Buffer", NVIDIA, 1999), with the floor's sheen brighter the
// lower it is seen by Schlick's approximation of Fresnel (Christophe Schlick,
// "An Inexpensive BRDF Model for Physically-based Rendering", Eurographics 1994).
import { useEffect, useRef, useState } from "react"
import { View, Text, mount, useFrame, useOrbit, useScene, useStage, type MeshModel } from "oj"
import { createSurface, polygonize, type Ball } from "./surface"
import { createMirror, reflect } from "./reflection"
import { fitDistance, ease } from "./fit"
import { Panel, Dial, Pill, Title, FAINT } from "./panel"

// The numbers to play with first.
const BALLS = 8            // how many blobs
const MELT = 1.0           // higher melts them together sooner: the surface sits where the field is 1 / MELT
const GRID = 40            // cubes along each side of the box the surface is found in
const SPEED = 1            // how fast they drift
const SIZE = 4.8           // metres across that box
// Neighbouring hues, pink through gold to violet, so where two melt together
// the join is a third bright colour rather than the grey between opposites.
const COLORS = ["#ff2d6f", "#ffb02e", "#a24dff", "#ff6a2e", "#e43cff", "#ff4fa8", "#ffd84a", "#7a55ff"]
const SHINE = 0.14         // roughness of the candy: 0 is a mirror
const METAL = 1            // 1 is chrome tinted by the colours, 0 is glossy plastic
const FLOOR = -2.0         // the floor's height, below the lowest a blob reaches
const GLOSS = 0.5          // how bright the blobs' reflection in the floor looks, 0 to 1
const FADE = 1.0           // metres above the floor at which a blob's reflection has faded to a third
const SHEEN = 0.5          // how bright the floor's glancing sheen is, 0 to 1

function srgb(hex: string): [number, number, number] {
    const n = parseInt(hex.slice(1), 16)
    return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]
}

/** Where ball i is at time t: a slow Lissajous loop of its own inside the box. */
function drift(i: number, t: number, ball: Ball): void {
    const a = 1.7 + (i * 0.37) % 0.9, b = 1.3 + (i * 0.53) % 0.8, c = 1.1 + (i * 0.71) % 0.7
    ball.x = 1.3 * Math.sin(t * a * 0.31 + i * 2.1)
    ball.y = 0.95 * Math.sin(t * b * 0.27 + i * 1.3)
    ball.z = 1.3 * Math.cos(t * c * 0.29 + i * 0.7)
}

function makeBalls(count: number): Ball[] {
    return Array.from({ length: count }, (_, i) => ({ x: 0, y: 0, z: 0, r: 0.42 + 0.12 * ((i * 7) % 3) / 2, color: srgb(COLORS[i % COLORS.length]) }))
}

function Metaballs() {
    const stage = useStage()
    const narrow = stage.width < 640
    const scene = useScene({
        camera: { fov: narrow ? 62 : 45 },
        background: "#06060b",
        // Below the horizon a dim warm rather than black: chrome near a mirror
        // shows the horizon as sharply as the sky has it, so a step there
        // would cross every blob as a crease.
        sky: { top: "#06060b", horizon: "#ffd9c2", bottom: "#4a3434", sun: { size: 3, glow: 30 } },
        reflections: "sky",
        sun: { direction: [-0.4, -1, 0.35], color: "#fff1e0", intensity: 1.3 },
        ambient: { sky: "#9fb0e0", ground: "#3a2a40", intensity: 1.0 },
    })
    // Looking down far enough that the bright horizon the chrome reflects is
    // above the picture, and the floor is the backdrop. The distance follows
    // the blobs (below), so any number of them stays in the picture.
    const orbit = useOrbit({ distance: narrow ? 9.6 : 5.6, pitch: narrow ? 38 : 26, yaw: 25, idleSpin: 8, distanceRange: [3, 24], target: TARGET, camera: scene })
    const fov = narrow ? 62 : 45

    const [count, setCount] = useState(BALLS)
    const [melt, setMelt] = useState(MELT)
    const [grid, setGrid] = useState(narrow ? 32 : GRID)
    const [speed, setSpeed] = useState(SPEED)
    const [facets, setFacets] = useState(false)
    const [stats, setStats] = useState({ triangles: 0, fps: 0 })

    const surface = useRef(createSurface())
    const balls = useRef(makeBalls(16))
    const mesh = useRef<MeshModel | null>(null)
    const mirror = useRef(createMirror())
    const mirrored = useRef<MeshModel | null>(null)
    const glaze = useRef<MeshModel | null>(null)
    const glazeMesh = useRef(floor(30, 96, FLOOR, 1 - Math.pow(GLOSS, 2.2), POOL))
    const under = useRef<MeshModel | null>(null)
    const underMesh = useRef(floor(400, 64, 2 * FLOOR - 2.5, 1, DARK, 24))
    // The distance the fit last wrote, and how far a pinch has moved it from the fit.
    const framing = useRef({ written: 0, zoom: 1 })
    const clock = useRef(0)
    const fps = useRef(0)

    useEffect(() => {
        if (!scene) return
        const s = surface.current
        polygonize(s, balls.current.slice(0, count), grid, SIZE, 1 / melt, facets)
        mesh.current = scene.mesh({ ...streams(s), roughness: SHINE, metallic: METAL })
        scene.spawn(mesh.current)
        // The floor is a dark glaze over the blobs' reflection, fading into the
        // sky at its rim so it has no edge.
        reflect(s, FLOOR, FADE, mirror.current)
        mirrored.current = scene.mesh({ ...mirrorStreams(s, mirror.current), roughness: SHINE, metallic: METAL, blend: "alpha" })
        scene.spawn(mirrored.current, { castShadows: false })
        // Blending happens in linear light, where a fifth of a colour looks
        // like half of it, so the cover is worked out from how bright it looks.
        glaze.current = scene.mesh({ ...glazeMesh.current, unlit: true, blend: "alpha" })
        scene.spawn(glaze.current, { castShadows: false })
        // And under the reflection, the dark the glaze shows wherever there is
        // no blob in it, out to near the horizon, in place of the sky below it,
        // with the same sheen: a look along one line meets the same angle on both.
        under.current = scene.mesh({ ...underMesh.current, unlit: true })
        scene.spawn(under.current, { castShadows: false })
        // Two coloured lamps either side, for rims the sun alone would leave dark.
        scene.pointLight({ position: [-3.2, 1.2, -2.2], color: "#ff4f9a", intensity: 2.2, range: 9 })
        scene.pointLight({ position: [3.2, 0.4, 2.4], color: "#3fd2ff", intensity: 2.2, range: 9 })
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [scene])

    useFrame((dt) => {
        if (!mesh.current) return
        clock.current += dt * speed
        const active = balls.current.slice(0, count)
        active.forEach((b, i) => drift(i, clock.current, b))
        const triangles = polygonize(surface.current, active, grid, SIZE, 1 / melt, facets)
        if (triangles > 0) {
            mesh.current.set(streams(surface.current))
            reflect(surface.current, FLOOR, FADE, mirror.current)
            mirrored.current?.set(mirrorStreams(surface.current, mirror.current))
            // Back far enough for every blob, eased so the camera breathes
            // rather than jumps; a pinch scales the fit rather than fighting it.
            const f = framing.current
            if (f.written > 0 && Math.abs(orbit.distance - f.written) > 1e-3) f.zoom *= orbit.distance / f.written
            const view = { yaw: orbit.yaw, pitch: orbit.pitch, fov, aspect: stage.width / Math.max(1, stage.height), fill: FILL[narrow ? 1 : 0] }
            // The blobs, and their reflection out to where it has faded to a
            // twentieth, so it sits whole under them rather than cut off by the frame.
            const blobs = fitDistance(surface.current.positions, surface.current.vertices, 3, TARGET, view, CLOSEST)
            const goal = fitDistance(mirror.current.positions, surface.current.vertices, 3, TARGET, view, blobs, FLOOR - FADE * 1.7) * f.zoom
            const next = f.written > 0 ? ease(orbit.distance, goal, 2.5, dt) : goal
            orbit.distance = next
            f.written = Math.min(24, Math.max(3, next))
        }
        for (const [model, data] of [[glaze.current, glazeMesh.current], [under.current, underMesh.current]] as const) {
            if (!model) continue
            sheen(data, orbit.eye)
            model.set({ positions: data.positions, normals: data.normals, colors: data.colors })
        }
        fps.current = dt > 0 ? (fps.current === 0 ? 1 / dt : fps.current + (1 / dt - fps.current) * 0.05) : fps.current
        const shown = { triangles: Math.round(triangles / 100) * 100, fps: Math.round(fps.current) }
        if (shown.triangles !== stats.triangles || shown.fps !== stats.fps) setStats(shown)
    })

    return (
        <View style={{ flexGrow: 1 }}>
            <View {...orbit.bind} style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }} />
            <Title name="Metaballs" line="Marching cubes, remeshed every frame" hint="Drag to turn, pinch or scroll to zoom" narrow={narrow} />
            <Panel narrow={narrow}>
                <Dial name="balls" value={count} low={1} high={16} step={1} digits={0} onChange={setCount} />
                <Dial name="melt" value={melt} low={0.5} high={2} digits={2} onChange={setMelt} />
                <Dial name="grid" value={grid} low={12} high={64} step={2} digits={0} onChange={setGrid} />
                <Dial name="speed" value={speed} low={0} high={2.5} digits={2} onChange={setSpeed}>
                    <Pill label="facets" on={facets} onToggle={() => setFacets(!facets)} />
                </Dial>
                <Text style={{ color: FAINT, fontSize: 11, marginTop: 10 }}>
                    {`${stats.triangles.toLocaleString("en-US")} triangles, ${stats.fps} fps`}
                </Text>
            </Panel>
        </View>
    )
}

/** The surface's live part, as the mesh takes it: views, never copies. */
function streams(s: ReturnType<typeof createSurface>) {
    const n = Math.max(3, s.vertices)
    return {
        positions: s.positions.subarray(0, n * 3),
        normals: s.normals.subarray(0, n * 3),
        colors: s.colors.subarray(0, n * 3),
        indices: s.indices.subarray(0, n),
    }
}

/** The mirrored surface's live part: its own positions, normals, winding and fading colours. */
function mirrorStreams(s: ReturnType<typeof createSurface>, m: ReturnType<typeof createMirror>) {
    const n = Math.max(3, s.vertices)
    return {
        positions: m.positions.subarray(0, n * 3),
        normals: m.normals.subarray(0, n * 3),
        colors: m.colors.subarray(0, n * 4),
        indices: m.indices.subarray(0, n),
    }
}

/** What the camera turns round. */
const TARGET: [number, number, number] = [0, -1.1, 0]
/** The share of the picture's width and height the blobs may fill, desktop then phone, clear of the title and the panel. */
const FILL: [readonly [number, number], readonly [number, number]] = [[0.76, 0.88], [0.82, 0.6]]
/** Metres: the camera comes no closer than this, however few the blobs. */
const CLOSEST = 4.6

const DARK = [0.03, 0.026, 0.04]
/** The sky's horizon, as the floor shows it at a glancing look. */
const HORIZON = [0.6, 0.45, 0.48]
/** The floor's colour under the blobs, as if a soft light hung over them. */
const POOL = [0.17, 0.125, 0.18]
/** Metres from the middle the light pool reaches. */
const POOL_RADIUS = 10

interface Floor {
    positions: Float32Array
    normals: Float32Array
    /** r, g, b and a a vertex, rewritten by sheen. */
    colors: Float32Array
    indices: Uint32Array
    /** Each vertex's colour before the sheen, r, g and b. */
    base: Float32Array
}

/**
 * A round floor, `radius` metres, at height `y`, in rings: `cover` opaque
 * near the middle, fading to nothing at the rim, and `centre` coloured in
 * the middle, darkening to DARK at POOL_RADIUS.
 */
function floor(radius: number, segments: number, y: number, cover: number, centre: number[], rings = 16): Floor {
    const count = 1 + rings * segments
    const positions = new Float32Array(count * 3), normals = new Float32Array(count * 3)
    const colors = new Float32Array(count * 4), base = new Float32Array(count * 3)
    const indices: number[] = []
    const put = (v: number, x: number, z: number, r: number, alpha: number) => {
        positions.set([x, y, z], v * 3)
        normals.set([0, 1, 0], v * 3)
        const light = Math.max(0, 1 - r / POOL_RADIUS)
        const glow = light * light * (3 - 2 * light)
        for (let i = 0; i < 3; i++) base[v * 3 + i] = DARK[i] + (centre[i] - DARK[i]) * glow
        colors[v * 4 + 3] = alpha
    }
    put(0, 0, 0, 0, cover)
    for (let r = 1; r <= rings; r++) {
        // Rings bunched toward the middle, where the light pool changes fastest.
        const t = (r / rings) * (r / rings)
        // Whole out to half the radius, then easing to nothing at the rim.
        const k = t <= 0.5 ? 1 : 1 - (t - 0.5) / 0.5
        for (let i = 0; i < segments; i++) {
            const a = (i / segments) * Math.PI * 2
            put(1 + (r - 1) * segments + i, Math.cos(a) * radius * t, Math.sin(a) * radius * t, radius * t, cover * k * k * (3 - 2 * k))
        }
    }
    for (let i = 0; i < segments; i++) indices.push(0, 1 + (i + 1) % segments, 1 + i)
    for (let r = 1; r < rings; r++) {
        const inner = 1 + (r - 1) * segments, outer = 1 + r * segments
        for (let i = 0; i < segments; i++) {
            const j = (i + 1) % segments
            indices.push(inner + i, outer + j, outer + i, inner + i, inner + j, outer + j)
        }
    }
    const result = { positions, normals, colors, indices: new Uint32Array(indices), base }
    sheen(result, [0, 10, 0])
    return result
}

/**
 * The floor's colours as seen from `eye`: each vertex its own colour, drawn
 * toward the sky's horizon by how much a glossy floor reflects at the angle
 * it is seen at, Schlick's (1 - cos)^5 over a floor that reflects 4% head on.
 * So it brightens toward the back, as a polished floor does, and reads as
 * one even where it shows nothing.
 */
function sheen(f: Floor, eye: readonly number[]): void {
    const P = f.positions, C = f.colors, B = f.base
    for (let v = 0, n = P.length / 3; v < n; v++) {
        const dx = P[v * 3] - eye[0], dy = P[v * 3 + 1] - eye[1], dz = P[v * 3 + 2] - eye[2]
        const cos = Math.min(1, Math.abs(dy) / Math.max(1e-6, Math.hypot(dx, dy, dz)))
        const fresnel = 0.04 + 0.96 * Math.pow(1 - cos, 5)
        const k = fresnel * SHEEN
        for (let i = 0; i < 3; i++) C[v * 4 + i] = B[v * 3 + i] + (HORIZON[i] - B[v * 3 + i]) * k
    }
}

mount(<Metaballs />)
