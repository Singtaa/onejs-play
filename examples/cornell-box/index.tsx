// A Cornell box, path traced in the browser: light followed as it bounces, the
// picture refining every frame. cornell.sl is the renderer; this file holds the
// values a visitor changes, starts the picture again when one changes, and picks
// how much work a frame can afford (budget.ts).
//
// The method: James Kajiya, "The rendering equation", SIGGRAPH 1986. The box:
// Goral, Torrance, Greenberg and Battaile, SIGGRAPH 1984. Glass and metal:
// Peter Shirley, "Ray Tracing in One Weekend".
import { useRef, useState } from "react"
import { View, Text, ShaderProgram, mount, useFrame, useOrbit, useStage } from "oj"
import cornell from "./cornell.sl"
import { SCALES, createBudget, stepBudget } from "./budget"
import { Panel, Dial, Title, FAINT } from "./panel"

// The numbers to play with first.
const LIGHT = 0.6          // the lamp's width in metres (the room is 2): bigger is softer shadows
const WARMTH = 0.5         // 0 is a cool sky blue lamp, 1 a warm tungsten one
const IOR = 1.5            // the ball's index of refraction: 1 is air, 1.5 glass, 2.4 diamond
const ROUGHNESS = 0.15     // the block's metal: 0 is a mirror, 1 brushed
const BOUNCES = 5          // how many times a path may bounce before it stops

/** 40 degrees from top to bottom, as a lens in screen heights. */
const LENS = 0.5 / Math.tan((40 / 2) * (Math.PI / 180))

function CornellBox() {
    const stage = useStage()
    const narrow = stage.width < 640
    // On a phone the picture takes the room between the title and the panel,
    // so the panel never covers the floor.
    const top = narrow ? 84 : 0
    const bottom = narrow ? 240 : 0
    const aspect = stage.width / Math.max(1, stage.height - top - bottom)
    // The room must fit across a tall screen too.
    const lens = aspect < 1 ? LENS * Math.max(0.4, aspect * 0.8) : LENS
    const orbit = useOrbit({ target: [0, 1, 0], distance: narrow ? 3.1 : 3.75, pitch: 4, yaw: 0, pitchRange: [-12, 25], distanceRange: [2.4, 4.6] })

    const [light, setLight] = useState(LIGHT)
    const [warmth, setWarmth] = useState(WARMTH)
    const [ior, setIor] = useState(IOR)
    const [roughness, setRoughness] = useState(ROUGHNESS)
    const [bounces, setBounces] = useState(BOUNCES)

    const budget = useRef(createBudget())
    const [, setBudgetChanged] = useState(0)
    // Paths a pixel folded into the picture since it last started again.
    // State, so the program is told every frame.
    const [samples, setSamples] = useState(0)
    const last = useRef("")

    // Keep the camera in front of the open side of the box.
    if (orbit.yaw > 35 && orbit.yaw < 180) orbit.yaw = 35
    if (orbit.yaw < 325 && orbit.yaw >= 180) orbit.yaw = 325

    const scale = SCALES[budget.current.scale]
    const spp = budget.current.paths
    const readout = `${(Math.floor(samples / 10) * 10).toLocaleString("en-US")} samples a pixel, ${spp} a frame`
    const key = [light, warmth, ior, roughness, bounces, ...orbit.eye, scale].join(" ")

    useFrame((dt) => {
        if (key !== last.current) {
            last.current = key
            setSamples(0)
        } else {
            setSamples((n) => n + spp)
        }
        if (stepBudget(budget.current, dt)) setBudgetChanged((n) => n + 1)
    })

    return (
        <View style={{ flexGrow: 1, backgroundColor: "#000000" }}>
            <View {...orbit.bind} style={{ position: "absolute", left: 0, top, right: 0, bottom }}>
                <ShaderProgram program={cornell} pixelRatio={scale}
                    uniforms={{ eye: orbit.eye, target: orbit.target, lens, samples, spp, bounces, lightSize: light, warmth, ior, roughness }}
                    style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }} />
            </View>
            <Title name="Cornell Box" line="Path traced, refining every frame" hint={narrow ? "Drag to look around" : `Drag to look around. ${readout}`} narrow={narrow} />
            {/* A strip along the bottom on a wide screen, where it covers only the floor nearest the camera. */}
            <Panel narrow={narrow} strip={!narrow}>
                <Dial name="light" value={light} low={0.2} high={1.6} digits={2} onChange={setLight} />
                <Dial name="warmth" value={warmth} low={0} high={1} digits={2} onChange={setWarmth} />
                <Dial name="glass" value={ior} low={1} high={2.4} digits={2} onChange={setIor} />
                <Dial name="metal" value={roughness} low={0} high={1} digits={2} onChange={setRoughness} />
                <Dial name="bounces" value={bounces} low={1} high={10} step={1} digits={0} onChange={setBounces} />
                {narrow && <Text style={{ color: FAINT, fontSize: 11, marginTop: 10 }}>{readout}</Text>}
            </Panel>
        </View>
    )
}

mount(<CornellBox />)
