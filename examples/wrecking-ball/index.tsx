// Wrecking Ball: a brick wall, a ball on a chain, and the same seconds played
// backwards so the wall builds itself again.
//
// Every brick is a rigid body in Rapier (rapier.rs), a solver in the line of
// Erin Catto's sequential impulses ("Iterative Dynamics with Temporal
// Coherence", GDC 2005). The wall is laid in running bond, each course
// shifted half a brick so no joint runs straight up. The ball rides a
// pendulum, theta = A cos(sqrt(g / L) t), so its swing slows as gravity
// weakens. The rewind is no simulation at all: every frame's poses are kept,
// played back in reverse, and the world is put back from a snapshot.

import { useEffect, useRef, useState } from "react"
import { View, Text, fx, mount, useFrame, useOrbit, useScene, useStage, useWorld, type Actor, type Body, type MeshModel, type Scene, type World } from "oj"
import { box, ball } from "./shapes"
import { layWall, swing, period, Recording, POSE, type Vec3 } from "./wall"
import { Panel, Dial, Title, FAINT } from "./panel"
import { ground, distance, rubble } from "./site"
import { emit, createDiscs, fill, facing, type Puff } from "./dust"

// The numbers to play with first.
const GRAVITY = 9.81        // metres per second squared
const BALL = 0.75           // the ball's radius, metres
const SWING = 50            // degrees out from straight down it starts from
const ROWS = 10             // courses of bricks
const COLUMNS = 12          // bricks along a course
const BRICK: Vec3 = [0.6, 0.3, 0.3]   // length, height, depth
const CHAIN = 7.5           // metres from the pivot to the ball's centre
const SLANT = -42           // degrees the swing comes in off square to the wall
const SMASH = 5.5           // seconds the wall falls for before it rewinds
const REWIND = 2.5          // how many times faster than it fell
const DUST = 260            // most puffs and chips alive at once
const MORTAR = 0.025        // metres of joint between bricks
const BRICK_COLORS = ["#b4553b", "#a24a34", "#c0664a", "#94432f", "#b85f45"]

const PIVOT: Vec3 = [0, CHAIN + 1.6, 0]

// A shade over the top of the sky, so the title reads against a bright horizon.
const shade = fx.canvas(4, 128)

interface Rig {
    bricks: Body[]
    /** Where each brick was laid. */
    home: Vec3[]
    actors: Actor[]
    ball: Body
    ballActor: Actor
    chain: Actor
    start: Uint8Array
    swingFrom: number
}

/**
 * Lays the wall and hangs the ball. The ball is kinematic: the game moves it,
 * and the world pushes every brick out of its way with the speed it moves at.
 */
function build(world: World, scene: Scene, models: Models, o: { radius: number, rows: number, swing: number, gravity: number }): Rig {
    const bricks: Body[] = []
    const actors: Actor[] = []
    const laid = layWall(COLUMNS, o.rows, BRICK[0], BRICK[1])
    laid.forEach((b, i) => {
        const actor = scene.spawn(b.width < BRICK[0] ? models.half : models.brick, { tint: BRICK_COLORS[(i * 7) % BRICK_COLORS.length] })
        actors.push(actor)
        bricks.push(world.box({ at: b.at, size: [b.width, BRICK[1], BRICK[2]], dynamic: true, friction: 0.7, actor }))
    })
    // Started high and to one side, clear of the wall, so the first frame
    // shows ball, chain and wall; it meets the wall about a second in.
    const swingFrom = period(CHAIN, o.gravity) / 4 - 1.25
    const at = swing(PIVOT, CHAIN, o.swing, o.gravity, swingFrom, SLANT)
    const ballActor = scene.spawn(models.ball, { scale: o.radius })
    const body = world.sphere({ at, radius: o.radius, kinematic: true, actor: ballActor })
    const chain = scene.spawn(models.chain)
    return { bricks, home: laid.map((b) => b.at), actors, ball: body, ballActor, chain, start: world.snapshot(), swingFrom }
}

function teardown(r: Rig) {
    for (const b of r.bricks) b.destroy()
    for (const a of r.actors) a.destroy()
    r.ball.destroy()
    r.ballActor.destroy()
    r.chain.destroy()
}

/** The chain from the pivot to the ball: a thin bar at their midpoint, tipped along the line between in the swing's plane. */
function hang(chain: Actor, at: Readonly<Vec3>) {
    const turn = SLANT * Math.PI / 180
    const out = (at[0] - PIVOT[0]) * Math.sin(turn) + (at[2] - PIVOT[2]) * Math.cos(turn)
    chain.position = [(PIVOT[0] + at[0]) / 2, (PIVOT[1] + at[1]) / 2, (PIVOT[2] + at[2]) / 2]
    chain.rotation = { yaw: SLANT, pitch: -Math.atan2(out, PIVOT[1] - at[1]) * 180 / Math.PI }
}

interface Models {
    brick: MeshModel
    half: MeshModel
    ball: MeshModel
    chain: MeshModel
}

type Phase = "smash" | "rewind" | "rest"

/** Bricks more than a few centimetres from where they were laid. */
function loose(home: readonly Vec3[], at: (i: number) => Readonly<Vec3>): number {
    let n = 0
    for (let i = 0; i < home.length; i++) {
        const p = at(i), h = home[i]!
        if (Math.hypot(p[0] - h[0], p[1] - h[1], p[2] - h[2]) > 0.05) n++
    }
    return n
}

function WreckingBall() {
    const stage = useStage()
    const narrow = stage.width < 640
    const scene = useScene({
        camera: { fov: narrow ? 58 : 40 },
        // Late afternoon: a deep blue overhead fading to a warm haze, which the
        // fog matches so the ground melts into the sky with no hard edge.
        sky: { top: "#16284a", horizon: "#e9b48a", bottom: "#c98f6c", sun: { size: 1.2, glow: 0.5 } },
        reflections: "sky",
        sun: { direction: [0.8, -0.38, 0.46], color: "#ffcf9a", intensity: 1.9 },
        ambient: { sky: "#9fb3d6", ground: "#8a6a4e", intensity: 0.75 },
    })
    const world = useWorld()
    const orbit = useOrbit({
        // A narrow screen looks at the wall more squarely, so the ball raised off to one side stays in frame.
        target: [0, 1.7, 0], distance: narrow ? 20.5 : 11.5, yaw: narrow ? -4 : 34, pitch: 10,
        pitchRange: [2, 45], distanceRange: [7, 26], camera: scene,
    })

    const [gravity, setGravity] = useState(GRAVITY)
    const [radius, setRadius] = useState(BALL)
    const [amplitude, setAmplitude] = useState(SWING)
    const [rows, setRows] = useState(ROWS)
    const [phase, setPhase] = useState<Phase>("smash")
    const [count, setCount] = useState(0)
    const [moved, setMoved] = useState(0)

    const scrim = fx.useTexture(shade, () => shade.gradient([{ color: [0.03, 0.04, 0.08, 0.6], at: 0 }, { color: [0.03, 0.04, 0.08, 0], at: 1 }], "down"))
    const models = useRef<Models | null>(null)
    const rig = useRef<Rig | null>(null)
    const recording = useRef<Recording | null>(null)
    const clock = useRef(0)
    const back = useRef(0)
    const shown = useRef<Phase>("smash")
    const movedRef = useRef(0)
    const floor = useRef<Body | null>(null)
    const puffs = useRef<Puff[]>([])
    const discs = useRef(createDiscs(DUST))
    const dust = useRef<MeshModel | null>(null)

    useEffect(() => {
        if (!scene || !world) return
        const steel = ball(1, 28)
        models.current = {
            // A little smaller than the bodies, so the joints between them read as mortar.
            brick: scene.mesh({ ...box(BRICK[0] - MORTAR, BRICK[1] - MORTAR, BRICK[2] - MORTAR / 2), roughness: 0.85 }),
            half: scene.mesh({ ...box(BRICK[0] / 2 - MORTAR, BRICK[1] - MORTAR, BRICK[2] - MORTAR / 2), roughness: 0.85 }),
            // Steel light enough to show the sky round its rim and the sun in it.
            ball: scene.mesh({ ...steel, color: "#5f646d", metallic: 1, roughness: 0.24 }),
            chain: scene.mesh({ ...box(0.07, CHAIN - 0.2, 0.07), color: "#2a2c30", metallic: 1, roughness: 0.5 }),
        }
        // The site: packed dirt, a concrete slab the wall stands on, and old rubble.
        // One static box under it all is the ground the bricks land on.
        floor.current = world.box({ at: [0, -0.5, 0], size: [120, 1, 120], friction: 0.8 })
        const d = discs.current
        dust.current = scene.mesh({ positions: d.positions, colors: d.colors, indices: d.indices, twoSided: true, blend: "alpha", unlit: true })
        scene.spawn(dust.current, { castShadows: false, receiveShadows: false })
        scene.spawn(scene.mesh({ ...ground(100, 100, [0.47, 0.36, 0.26]), roughness: 1 }))
        scene.spawn(scene.mesh({ ...distance(48, [0.4, 0.31, 0.23], [0.91, 0.71, 0.54]), roughness: 1 }))
        // Thick enough to show an edge above the dirt, cast in panels with dark seams.
        const slab = scene.mesh({ ...box(10, 0.24, 5), color: "#7a6f62", roughness: 0.92 })
        scene.spawn(slab, { position: [0, -0.11, 0.6] })
        const seam = scene.mesh({ ...box(0.035, 0.01, 5), color: "#3e362e", roughness: 1 })
        for (const x of [-2.5, 0, 2.5]) scene.spawn(seam, { position: [x, 0.006, 0.6], castShadows: false })
        const cross = scene.mesh({ ...box(10, 0.01, 0.035), color: "#3e362e", roughness: 1 })
        scene.spawn(cross, { position: [0, 0.006, 0.6], castShadows: false })
        const stone = scene.mesh({ ...box(0.34, 0.16, 0.22), color: "#8f8a82", roughness: 0.95 })
        const shard = scene.mesh({ ...box(0.28, 0.14, 0.14), color: "#8e4a35", roughness: 0.9 })
        scene.scatter(stone, rubble(70, 6, 16, 3))
        scene.scatter(shard, rubble(50, 6, 14, 5))
    }, [scene, world])

    // Any change lays the wall again and starts the swing over.
    useEffect(() => {
        if (!scene || !world || !models.current) return
        world.gravity = [0, -gravity, 0]
        const r = build(world, scene, models.current, { radius, rows, swing: amplitude, gravity })
        rig.current = r
        setCount(r.bricks.length)
        recording.current = new Recording(r.bricks.length + 1)
        clock.current = 0
        back.current = 0
        hang(r.chain, r.ball.position)
        puffs.current = []
        // Dust where the ball strikes, and a little where a brick lands hard.
        let seed = 0
        const smashing = () => clock.current >= 0 && clock.current < SMASH
        const offs = [r.ball.onTouch((_, c) => {
            if (!smashing()) return
            const v = r.ball.velocity, l = Math.hypot(v[0], v[2]) || 1
            emit(puffs.current, DUST, c.point ?? r.ball.position, [v[0] / l, 0, v[2] / l], Math.max(c.speed, 4), clock.current, 4, 2, ++seed)
        })]
        for (const b of r.bricks) offs.push(b.onTouch((other, c) => {
            if (!smashing() || other !== floor.current || c.speed < 2.5) return
            emit(puffs.current, DUST, c.point ?? b.position, [0, 0, 0], c.speed, clock.current, 1, 0, ++seed)
        }))
        return () => {
            for (const off of offs) off()
            teardown(r)
        }
    }, [scene, world, gravity, radius, amplitude, rows])

    useFrame((dt) => {
        const r = rig.current, rec = recording.current
        if (!r || !rec || !world) return
        const all = r.bricks.length
        let next: Phase = shown.current
        if (clock.current < SMASH) {
            next = "smash"
            clock.current += dt
            const at = swing(PIVOT, CHAIN, amplitude, gravity, r.swingFrom + clock.current, SLANT)
            r.ball.position = at
            hang(r.chain, at)
            rec.add((i, out, o) => {
                const b = i < all ? r.bricks[i]! : r.ball
                const p = b.position, q = b.rotation
                out[o] = p[0]; out[o + 1] = p[1]; out[o + 2] = p[2]
                out[o + 3] = q.yaw; out[o + 4] = q.pitch; out[o + 5] = q.roll
            }, clock.current)
            if (clock.current >= SMASH) {
                // From here the actors move from the recording, not their bodies.
                for (const b of r.bricks) b.actor = null
                r.ball.actor = null
                back.current = 0
            }
        } else if (back.current < rec.length - 1) {
            next = "rewind"
            back.current = Math.min(rec.length - 1, back.current + REWIND * dt * 60)
            const f = rec.at(back.current)!
            for (let i = 0; i <= all; i++) {
                const a = i < all ? r.actors[i]! : r.ballActor
                const o = i * POSE
                a.position = [f[o]!, f[o + 1]!, f[o + 2]!]
                a.rotation = { yaw: f[o + 3]!, pitch: f[o + 4]!, roll: f[o + 5]! }
            }
            hang(r.chain, [f[all * POSE]!, f[all * POSE + 1]!, f[all * POSE + 2]!])
            if (back.current >= rec.length - 1) {
                // Back where it began: the world too, from the snapshot taken then.
                world.restore(r.start)
                r.bricks.forEach((b, i) => { b.actor = r.actors[i]! })
                r.ball.actor = r.ballActor
                clock.current = -0.6
                rec.clear()
                puffs.current = []
                next = "rest"
            }
        } else {
            next = "rest"
        }
        if (clock.current < 0) {
            // A breath with the wall whole before the next swing.
            clock.current = Math.min(0, clock.current + dt)
            if (clock.current < 0) next = "rest"
        }
        // The dust at the moment on screen, so it settles back into the hit as the wall rewinds.
        if (dust.current) {
            const now = next === "rewind" ? rec.timeAt(back.current) : clock.current
            const { right, up } = facing(orbit.eye, orbit.target)
            fill(discs.current, puffs.current, now, right, up)
            dust.current.set({ positions: discs.current.positions, colors: discs.current.colors })
        }
        // Measured from what is on screen: the bodies, or the frame played back.
        const f = next === "rewind" ? rec.at(back.current) : null
        const n = f ? loose(r.home, (i) => [f[i * POSE]!, f[i * POSE + 1]!, f[i * POSE + 2]!]) : loose(r.home, (i) => r.bricks[i]!.position)
        if (n !== movedRef.current) {
            movedRef.current = n
            setMoved(n)
        }
        if (next !== shown.current) {
            shown.current = next
            setPhase(next)
        }
    })

    const status = `${moved} of ${count} bricks loose${phase === "rewind" ? ", rewinding" : ""}`
    return (
        <View style={{ flexGrow: 1 }}>
            <View {...orbit.bind} style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }} />
            <View pickingMode="Ignore" style={{ position: "absolute", left: 0, top: 0, right: 0, height: narrow ? 150 : 170, backgroundImage: scrim }} />
            <Title name="Wrecking Ball" line="Rigid bodies, then the same seconds backwards" hint={narrow ? "Drag to look around" : `Drag to look around. ${status}`} narrow={narrow} />
            <Panel narrow={narrow} strip={!narrow}>
                <Dial name="gravity" value={gravity} low={1} high={20} digits={1} onChange={setGravity} />
                <Dial name="ball" value={radius} low={0.3} high={1.4} digits={2} onChange={setRadius} />
                <Dial name="swing" value={amplitude} low={15} high={75} step={1} digits={0} onChange={setAmplitude} />
                <Dial name="rows" value={rows} low={3} high={16} step={1} digits={0} onChange={setRows} />
                {narrow && <Text style={{ color: FAINT, fontSize: 11, marginTop: 10 }}>{status}</Text>}
            </Panel>
        </View>
    )
}

mount(<WreckingBall />)
