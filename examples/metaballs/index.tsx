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
// via the Stencil Buffer", NVIDIA, 1999).
import { useEffect, useRef, useState } from "react"
import { View, Text, mount, useFrame, useOrbit, useScene, useStage, type MeshModel } from "oj"
import { createSurface, polygonize, type Ball } from "./surface"
import { createMirror, reflect } from "./reflection"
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
const SHINE = 0.08         // roughness of the candy: 0 is a mirror
const METAL = 1            // 1 is chrome tinted by the colours, 0 is glossy plastic
const FLOOR = -2.2         // the floor's height, below the lowest a blob reaches
const GLOSS = 0.35         // how bright the blobs' reflection in the floor looks, 0 to 1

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
        sky: { top: "#06060b", horizon: "#ffd9c2", bottom: "#07060a", sun: { size: 3, glow: 30 } },
        reflections: "sky",
        sun: { direction: [-0.4, -1, 0.35], color: "#fff1e0", intensity: 1.3 },
        ambient: { sky: "#9fb0e0", ground: "#3a2a40", intensity: 1.0 },
    })
    // Looking down far enough that the bright horizon the chrome reflects is
    // above the picture, and the floor is the backdrop.
    const orbit = useOrbit({ distance: narrow ? 9.6 : 5.6, pitch: narrow ? 38 : 26, yaw: 25, idleSpin: 8, distanceRange: [3.5, 14], target: [0, -0.3, 0], camera: scene })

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
        reflect(s, FLOOR, mirror.current)
        mirrored.current = scene.mesh({ ...mirrorStreams(s, mirror.current), roughness: SHINE, metallic: METAL })
        scene.spawn(mirrored.current, { castShadows: false })
        // Blending happens in linear light, where a fifth of a colour looks
        // like half of it, so the cover is worked out from how bright it looks.
        scene.spawn(scene.mesh({ ...floor(30, 96, FLOOR, 1 - Math.pow(GLOSS, 2.2), POOL), unlit: true, blend: "alpha" }), { castShadows: false })
        // And under the reflection, the dark the glaze shows wherever there is
        // no blob in it, out to near the horizon, in place of the sky below it.
        scene.spawn(scene.mesh({ ...floor(400, 64, 2 * FLOOR - 2.5, 1, DARK), unlit: true }), { castShadows: false })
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
            reflect(surface.current, FLOOR, mirror.current)
            mirrored.current?.set(mirrorStreams(surface.current, mirror.current))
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

/** The mirrored surface's live part: its own positions, normals and winding, the surface's colours. */
function mirrorStreams(s: ReturnType<typeof createSurface>, m: ReturnType<typeof createMirror>) {
    const n = Math.max(3, s.vertices)
    return {
        positions: m.positions.subarray(0, n * 3),
        normals: m.normals.subarray(0, n * 3),
        colors: s.colors.subarray(0, n * 3),
        indices: m.indices.subarray(0, n),
    }
}

const DARK = [0.03, 0.026, 0.04]
/** The floor's colour under the blobs, as if a soft light hung over them. */
const POOL = [0.15, 0.11, 0.16]

/**
 * A round floor, `radius` metres, at height `y`, in rings: `cover` opaque
 * near the middle, fading to nothing at the rim, and `centre` coloured in
 * the middle, darkening to DARK a third of the way out.
 */
function floor(radius: number, segments: number, y: number, cover: number, centre: number[]) {
    const RINGS = 12
    const positions: number[] = [0, y, 0]
    const colors: number[] = [...centre, cover]
    const indices: number[] = []
    for (let r = 1; r <= RINGS; r++) {
        // Rings bunched toward the middle, where the light pool changes fastest.
        const t = (r / RINGS) * (r / RINGS)
        // Whole out to half the radius, then easing to nothing at the rim.
        const k = t <= 0.5 ? 1 : 1 - (t - 0.5) / 0.5
        const alpha = cover * k * k * (3 - 2 * k)
        const light = Math.max(0, 1 - t * 3)
        const glow = light * light * (3 - 2 * light)
        const tint = centre.map((c, i) => DARK[i] + (c - DARK[i]) * glow)
        for (let i = 0; i < segments; i++) {
            const a = (i / segments) * Math.PI * 2
            positions.push(Math.cos(a) * radius * t, y, Math.sin(a) * radius * t)
            colors.push(...tint, alpha)
        }
    }
    for (let i = 0; i < segments; i++) indices.push(0, 1 + (i + 1) % segments, 1 + i)
    for (let r = 1; r < RINGS; r++) {
        const inner = 1 + (r - 1) * segments, outer = 1 + r * segments
        for (let i = 0; i < segments; i++) {
            const j = (i + 1) % segments
            indices.push(inner + i, outer + j, outer + i, inner + i, inner + j, outer + j)
        }
    }
    return { positions, colors, indices }
}

mount(<Metaballs />)
