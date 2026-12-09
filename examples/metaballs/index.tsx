// Metaballs: blobs that melt into each other, meshed afresh every frame by
// marching cubes (surface.ts) and drawn as one glossy model.
//
// The blobs: Jim Blinn, "A generalization of algebraic surface drawing", ACM
// Transactions on Graphics 1 (1982). The meshing: William Lorensen and Harvey
// Cline, "Marching cubes", SIGGRAPH 1987, with Paul Bourke's case table,
// paulbourke.net/geometry/polygonise
import { useEffect, useRef, useState } from "react"
import { View, Text, mount, useFrame, useOrbit, useScene, useStage, type MeshModel } from "oj"
import { createSurface, polygonize, type Ball } from "./surface"
import { Panel, Dial, Pill, Title, FAINT } from "./panel"

// The numbers to play with first.
const BALLS = 8            // how many blobs
const MELT = 1.0           // higher melts them together sooner: the surface sits where the field is 1 / MELT
const GRID = 40            // cubes along each side of the box the surface is found in
const SPEED = 1            // how fast they drift
const SIZE = 4.8           // metres across that box
const COLORS = ["#ff5d73", "#ffb547", "#5ce1e6", "#9b6bff", "#ff7ad9", "#7dff8a", "#4f8bff", "#ffe066"]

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
        background: "#0c0e18",
        sky: { top: "#0c0e18", horizon: "#3d4475", bottom: "#07080d", sun: false },
        reflections: "sky",
        sun: { direction: [-0.4, -1, 0.35], color: "#fff1e0", intensity: 1.3 },
        ambient: { sky: "#9fb0e0", ground: "#3a2a40", intensity: 1.0 },
    })
    const orbit = useOrbit({ distance: narrow ? 8.8 : 6.6, pitch: 18, yaw: 25, idleSpin: 8, distanceRange: [3.5, 14], target: [0, -0.3, 0], camera: scene })

    const [count, setCount] = useState(BALLS)
    const [melt, setMelt] = useState(MELT)
    const [grid, setGrid] = useState(narrow ? 32 : GRID)
    const [speed, setSpeed] = useState(SPEED)
    const [facets, setFacets] = useState(false)
    const [stats, setStats] = useState({ triangles: 0, fps: 0 })

    const surface = useRef(createSurface())
    const balls = useRef(makeBalls(16))
    const mesh = useRef<MeshModel | null>(null)
    const clock = useRef(0)
    const fps = useRef(0)

    useEffect(() => {
        if (!scene) return
        const s = surface.current
        polygonize(s, balls.current.slice(0, count), grid, SIZE, 1 / melt, facets)
        mesh.current = scene.mesh({ ...streams(s), roughness: 0.12 })
        scene.spawn(mesh.current)
        const floor = scene.mesh({ ...disc(4.5, 64, -2.2), color: "#0e0f17", roughness: 0.75 })
        scene.spawn(floor)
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
        if (triangles > 0) mesh.current.set(streams(surface.current))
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

/** A flat round floor, `radius` metres, at height `y`. */
function disc(radius: number, segments: number, y: number) {
    const positions = [0, y, 0]
    const indices: number[] = []
    for (let i = 0; i <= segments; i++) {
        const a = (i / segments) * Math.PI * 2
        positions.push(Math.cos(a) * radius, y, Math.sin(a) * radius)
        if (i > 0) indices.push(0, i + 1, i)
    }
    return { positions, indices }
}

mount(<Metaballs />)
