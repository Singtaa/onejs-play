// Mandelbulb: a 3D fractal drawn by one shader, every pixel a ray marched
// through a distance estimate. mandelbulb.sl is the whole picture; this file
// turns the camera, holds the values a visitor plays with, and decides how many
// pixels the GPU can afford (governor.ts).
//
// The shape: Daniel White and Paul Nylander, 2009. The marching: John C. Hart,
// "Sphere tracing", The Visual Computer 12 (1996). The distance estimate and
// the orbit-trap colours: Inigo Quilez, iquilezles.org/articles/mandelbulb
import { useRef, useState } from "react"
import { View, Text, ShaderProgram, mount, useFrame, useOrbit, useStage } from "oj"
import bulb from "./mandelbulb.sl"
import { createGovernor, stepGovernor, smoothFps } from "./governor"
import { Panel, Dial, Swatches, Pill, Title, FAINT } from "./panel"

// The numbers to play with first.
const POWER = 8            // the exponent: 2 is a lumpy ball, 8 the classic bulb
const DETAIL = 8           // iterations per point: fewer smooths it, more carves it
const GLOW = 0.9           // the halo round its edge
const SPIN = 9             // degrees a second it turns until you drag it
const BREATHE = 1.2        // how far the power sways either side while breathing

interface Palette { deep: string, warm: string, cool: string, sky: string }

const PALETTES: readonly Palette[] = [
    { deep: "#2a0f3d", warm: "#ffb35c", cool: "#3fc7d6", sky: "#0b0d1a" },
    { deep: "#06302c", warm: "#a6ffd8", cool: "#3a7bff", sky: "#04080d" },
    { deep: "#3d0a26", warm: "#ff7aa8", cool: "#ffd27a", sky: "#13070f" },
    { deep: "#22201c", warm: "#f3eadb", cool: "#86a3c4", sky: "#0c0c0e" },
]

/** 40 degrees from top to bottom, as a lens in screen heights. */
const LENS = 0.5 / Math.tan((40 / 2) * (Math.PI / 180))

function hex(c: string): [number, number, number, number] {
    const n = parseInt(c.slice(1), 16)
    return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255, 1]
}

function Mandelbulb() {
    const stage = useStage()
    const narrow = stage.width < 640
    const orbit = useOrbit({ distance: narrow ? 3.8 : 3.4, pitch: 22, yaw: 30, idleSpin: SPIN, distanceRange: [1.6, 6] })
    // The lens is set by height, so a tall screen would crop the bulb's sides:
    // there it widens until the bulb fits across.
    const aspect = stage.width / stage.height
    const lens = aspect < 1 ? LENS * Math.max(0.45, aspect * 1.18) : LENS

    const [power, setPower] = useState(POWER)
    const [detail, setDetail] = useState(DETAIL)
    const [glow, setGlow] = useState(GLOW)
    const [palette, setPalette] = useState(0)
    const [breathe, setBreathe] = useState(true)

    const [scale, setScale] = useState(1)
    const governor = useRef(createGovernor(1))
    const fps = useRef(0)
    const [shownFps, setShownFps] = useState(0)
    const phase = useRef(0)
    const [sway, setSway] = useState(0)

    useFrame((dt) => {
        const next = stepGovernor(governor.current, dt, Math.min(stage.pixelRatio, 2))
        if (next !== null) setScale(next)
        fps.current = smoothFps(fps.current, dt)
        const rounded = Math.round(fps.current)
        if (rounded !== shownFps) setShownFps(rounded)
        if (breathe) {
            phase.current += dt
            setSway(Math.sin(phase.current * 0.45) * BREATHE)
        }
    })

    const p = PALETTES[palette]
    const shown = breathe ? Math.max(2, power + sway) : power

    return (
        <View style={{ flexGrow: 1, backgroundColor: p.sky }}>
            <View {...orbit.bind} style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}>
                <ShaderProgram program={bulb} pixelRatio={scale}
                    uniforms={{
                        eye: orbit.eye, target: orbit.target, lens,
                        power: shown, detail, glow,
                        deep: hex(p.deep), warm: hex(p.warm), cool: hex(p.cool), sky: hex(p.sky),
                    }}
                    style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }} />
            </View>
            <Title name="Mandelbulb" line="A 3D fractal, raymarched in one shader" hint="Drag to turn, pinch or scroll to zoom" narrow={narrow} />
            <Panel narrow={narrow}>
                <Dial name="power" value={power} low={2} high={16} digits={1} onChange={setPower} />
                <Dial name="detail" value={detail} low={2} high={12} step={1} digits={0} onChange={setDetail} />
                <Dial name="glow" value={glow} low={0} high={2} digits={2} onChange={setGlow} />
                <Swatches name="colour" colors={PALETTES.map((x) => x.warm)} chosen={palette} onChoose={setPalette}>
                    <Pill label="breathe" on={breathe} onToggle={() => setBreathe(!breathe)} />
                </Swatches>
                <Text style={{ color: FAINT, fontSize: 11, marginTop: 10 }}>
                    {`${shownFps} fps at ${scale.toFixed(2)} pixels a point`}
                </Text>
            </Panel>
        </View>
    )
}

mount(<Mandelbulb />)
