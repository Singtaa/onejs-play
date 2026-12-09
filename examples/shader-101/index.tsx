// Shader 101: a 3D fractal drawn by one shader, every pixel a ray marched
// through a distance estimate, and one number in it to change. mandelbulb.sl
// is the whole picture; this file turns the camera, asks for the edit, and
// decides how many pixels the GPU can afford (governor.ts).
//
// The shape: Daniel White and Paul Nylander, 2009. The marching: John C. Hart,
// "Sphere tracing", The Visual Computer 12 (1996). The distance estimate and
// the orbit-trap colours: Inigo Quilez, iquilezles.org/articles/mandelbulb
import { useRef, useState } from "react"
import { View, ShaderProgram, mount, useFrame, useOrbit, useStage } from "oj"
import bulb from "./mandelbulb.sl"
import { createGovernor, stepGovernor } from "./governor"
import { LessonCard, useEdited, type Next } from "./lesson"

const SPIN = 9             // degrees a second it turns until you drag it
// The next 101 in Home's row, once it is on the site: { to: "@learn/neural-net-101", title: "Neural Net 101" }.
const NEXT: Next | null = null

/** 40 degrees from top to bottom, as a lens in screen heights. */
const LENS = 0.5 / Math.tan((40 / 2) * (Math.PI / 180))

function Shader101() {
    const stage = useStage()
    const narrow = stage.width < 640
    const orbit = useOrbit({ distance: narrow ? 4.0 : 3.4, pitch: 22, yaw: 30, idleSpin: SPIN, distanceRange: [1.6, 6] })
    // The lens is set by height, so a tall screen would crop the bulb's sides:
    // there it widens until the bulb fits across.
    const aspect = stage.width / stage.height
    const lens = aspect < 1 ? LENS * Math.max(0.45, aspect * 1.18) : LENS
    // The bulb sits a little up on a phone, clear of the card under it.
    const target: [number, number, number] = narrow ? [0, -0.35, 0] : [0, 0, 0]

    const [scale, setScale] = useState(1)
    const governor = useRef(createGovernor(1))
    useFrame((dt) => {
        const next = stepGovernor(governor.current, dt, Math.min(stage.pixelRatio, 2))
        if (next !== null) setScale(next)
    })

    // The shader's own defaults are what the edit changes, so they are what is watched.
    const edited = useEdited("shader-101.start", bulb)

    return (
        <View style={{ flexGrow: 1, backgroundColor: "#0b0d1a" }}>
            <View {...orbit.bind} style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}>
                {/* power, detail, glow and the colours come from mandelbulb.sl's defaults. */}
                <ShaderProgram program={bulb} pixelRatio={scale} uniforms={{ eye: orbit.eye, target, lens }}
                    style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }} />
            </View>
            <LessonCard course="SHADER 101" title="One shader, every pixel" narrow={narrow} edited={edited} next={NEXT}
                ask="This fractal is one shader, run for every pixel at once. Open mandelbulb.sl, change power = 8 to power = 5, and save."
                done="A new shape, from one number. Every pixel ran your edit on the GPU. Try 6 or 12: each power is its own fractal." />
        </View>
    )
}

mount(<Shader101 />)
