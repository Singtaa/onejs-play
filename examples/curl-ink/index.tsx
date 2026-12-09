// Curl Ink: inks poured into a flow made of noise, and a finger to stir them.
// ink.sl is the whole effect; this file holds the controls and turns a drag
// into a swirl and a shove.

import { useRef, useState } from "react"
import { View, ShaderProgram, fx, mount, useFrame, useStage } from "oj"
import ink from "./ink.sl"
import { Panel, Dial, Title } from "./panel"
import { centred, velocity, type Pair } from "./finger"

// The numbers to play with first.
const FLOW = 1          // how fast the ink is carried
const EDDIES = 2.2      // how many swirls across the picture: higher is smaller
const INK = 1           // how much the four sources pour
const FADE = 0.2        // how quickly old ink sinks back into the dark
const PIXELS = 1        // pixels a point drawn: lower is softer and cheaper

// A shade over the top, so the title reads over bright ink.
const shade = fx.canvas(4, 128)

interface Pointer {
    localX: number
    localY: number
    pressure?: number
}

function CurlInk() {
    const stage = useStage()
    const narrow = stage.width < 640
    // Dense through the three lines of text, then fading out below them.
    const scrim = fx.useTexture(shade, () => shade.gradient([
        { color: [0.01, 0.01, 0.03, 0.88], at: 0 },
        { color: [0.01, 0.01, 0.03, 0.72], at: 0.5 },
        { color: [0.01, 0.01, 0.03, 0], at: 1 },
    ], "down"))
    const [flow, setFlow] = useState(FLOW)
    const [eddies, setEddies] = useState(EDDIES)
    const [amount, setAmount] = useState(INK)
    const [fade, setFade] = useState(FADE)

    // The finger, in the program's units: 0 in the middle, the shorter side 1 across.
    const [finger, setFinger] = useState({ at: [0, 0] as Pair, push: [0, 0] as Pair, down: false })
    const last = useRef<{ at: Pair, t: number } | null>(null)
    const clock = useRef(0)
    useFrame((dt) => {
        clock.current += dt
        // A finger held still stops shoving.
        if (finger.down && clock.current - (last.current?.t ?? 0) > 0.08 && (finger.push[0] !== 0 || finger.push[1] !== 0)) {
            setFinger((f) => ({ ...f, push: [0, 0] }))
        }
    })

    const touch = (e: Pointer, down: boolean) => {
        const at = centred(e.localX, e.localY, stage.width, stage.height)
        const now = clock.current
        const prev = last.current
        const push: Pair = prev && down ? velocity(prev.at, prev.t, at, now) : [0, 0]
        last.current = down ? { at, t: now } : null
        setFinger({ at, push, down })
    }

    return (
        <View style={{ flexGrow: 1, backgroundColor: "#03030a" }}>
            <View passThrough
                onPointerDown={(e: Pointer) => touch(e, true)}
                onPointerMove={(e: Pointer) => { if ((e.pressure ?? 0) > 0 || finger.down) touch(e, true) }}
                onPointerUp={(e: Pointer) => touch(e, false)}
                onPointerLeave={(e: Pointer) => { if (finger.down) touch(e, false) }}
                style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}
            >
                <ShaderProgram program={ink} pixelRatio={PIXELS}
                    uniforms={{ flow, eddies, ink: amount, fade, pointer: finger.at, push: finger.push, stir: finger.down ? 1 : 0 }}
                    style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }} />
            </View>
            <View pickingMode="Ignore" style={{ position: "absolute", left: 0, top: 0, right: 0, height: narrow ? 170 : 190, backgroundImage: scrim }} />
            <Title name="Curl Ink" line="Ink stirred by curl noise, no fluid solver" hint="Drag to stir" narrow={narrow} />
            <Panel narrow={narrow} strip={!narrow}>
                <Dial name="flow" value={flow} low={0} high={3} digits={2} onChange={setFlow} />
                <Dial name="eddies" value={eddies} low={1} high={6} digits={1} onChange={setEddies} />
                <Dial name="ink" value={amount} low={0} high={2} digits={2} onChange={setAmount} />
                <Dial name="fade" value={fade} low={0} high={1} digits={2} onChange={setFade} />
            </Panel>
        </View>
    )
}

mount(<CurlInk />)
