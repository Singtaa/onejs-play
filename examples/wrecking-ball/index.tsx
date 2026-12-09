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
import { View, Text, mount, useFrame, useOrbit, useScene, useStage, useWorld, type Actor, type Body, type MeshModel, type Scene, type World } from "oj"
import { box, ball } from "./shapes"
import { layWall, swing, period, Recording, POSE, type Vec3 } from "./wall"
import { Panel, Dial, Title, FAINT } from "./panel"

// The numbers to play with first.
const GRAVITY = 9.81        // metres per second squared
const BALL = 0.75           // the ball's radius, metres
const SWING = 50            // degrees out from straight down it starts from
const ROWS = 10             // courses of bricks
const COLUMNS = 12          // bricks along a course
const BRICK: Vec3 = [0.6, 0.3, 0.3]   // length, height, depth
const CHAIN = 7.5           // metres from the pivot to the ball's centre
const SMASH = 5.5           // seconds the wall falls for before it rewinds
const REWIND = 2.5          // how many times faster than it fell
const BRICK_COLORS = ["#b4553b", "#a24a34", "#c0664a", "#94432f", "#b85f45"]

const PIVOT: Vec3 = [0, CHAIN + 1.6, 0]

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
    // Started so the ball meets the wall a little under a second in.
    const swingFrom = period(CHAIN, o.gravity) / 4 - 0.85
    const at = swing(PIVOT, CHAIN, o.swing, o.gravity, swingFrom)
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

/** The chain from the pivot to the ball: a thin bar at their midpoint, turned along the line between. */
function hang(chain: Actor, at: Readonly<Vec3>) {
    const dy = PIVOT[1] - at[1], dz = at[2] - PIVOT[2]
    chain.position = [PIVOT[0], (PIVOT[1] + at[1]) / 2, (PIVOT[2] + at[2]) / 2]
    chain.rotation = { pitch: -Math.atan2(dz, dy) * 180 / Math.PI }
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
        sky: { top: "#0d1528", horizon: "#6d89b0", bottom: "#2a2f38" },
        reflections: "sky",
        sun: { direction: [0.55, -0.6, 0.5], color: "#ffe2bf", intensity: 1.5 },
        ambient: { sky: "#9fb6dd", ground: "#5a524a", intensity: 0.85 },
        fog: { color: "#5d7699", near: 25, far: 80 },
    })
    const world = useWorld()
    const orbit = useOrbit({
        target: [0, 1.7, 0], distance: narrow ? 17 : 11.5, yaw: 34, pitch: 10,
        pitchRange: [2, 45], distanceRange: [7, 26], camera: scene,
    })

    const [gravity, setGravity] = useState(GRAVITY)
    const [radius, setRadius] = useState(BALL)
    const [amplitude, setAmplitude] = useState(SWING)
    const [rows, setRows] = useState(ROWS)
    const [phase, setPhase] = useState<Phase>("smash")
    const [count, setCount] = useState(0)
    const [moved, setMoved] = useState(0)

    const models = useRef<Models | null>(null)
    const rig = useRef<Rig | null>(null)
    const recording = useRef<Recording | null>(null)
    const clock = useRef(0)
    const back = useRef(0)
    const shown = useRef<Phase>("smash")
    const movedRef = useRef(0)

    useEffect(() => {
        if (!scene || !world) return
        const steel = ball(1, 28)
        models.current = {
            brick: scene.mesh({ ...box(BRICK[0], BRICK[1], BRICK[2]), roughness: 0.85 }),
            half: scene.mesh({ ...box(BRICK[0] / 2, BRICK[1], BRICK[2]), roughness: 0.85 }),
            ball: scene.mesh({ ...steel, color: "#3b3f46", metallic: 1, roughness: 0.28 }),
            chain: scene.mesh({ ...box(0.07, CHAIN - 0.2, 0.07), color: "#2a2c30", metallic: 1, roughness: 0.5 }),
        }
        // The ground: static, its top at y = 0.
        const ground = scene.mesh({ ...box(60, 1, 60), color: "#5b6069", roughness: 0.95 })
        world.box({ at: [0, -0.5, 0], size: [60, 1, 60], friction: 0.8, actor: scene.spawn(ground) })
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
        return () => teardown(r)
    }, [scene, world, gravity, radius, amplitude, rows])

    useFrame((dt) => {
        const r = rig.current, rec = recording.current
        if (!r || !rec || !world) return
        const all = r.bricks.length
        let next: Phase = shown.current
        if (clock.current < SMASH) {
            next = "smash"
            clock.current += dt
            const at = swing(PIVOT, CHAIN, amplitude, gravity, r.swingFrom + clock.current)
            r.ball.position = at
            hang(r.chain, at)
            rec.add((i, out, o) => {
                const b = i < all ? r.bricks[i]! : r.ball
                const p = b.position, q = b.rotation
                out[o] = p[0]; out[o + 1] = p[1]; out[o + 2] = p[2]
                out[o + 3] = q.yaw; out[o + 4] = q.pitch; out[o + 5] = q.roll
            })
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
                rec.frames.length = 0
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
