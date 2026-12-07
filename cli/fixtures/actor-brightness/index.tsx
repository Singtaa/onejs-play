import { useEffect } from "react"
import { mount, useScene } from "oj"

// An icosahedron with independent vertices per face so its lighting gives
// a range of values across a single opaque silhouette.
const t = (1 + Math.sqrt(5)) / 2
const points = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
    [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
]
const faces = [
    0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11,
    1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8,
    3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9,
    4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1,
]
const positions = new Float32Array(faces.flatMap((point) => points[point]!.map((v) => v * 0.61)))
const indices = Uint32Array.from(faces, (_, i) => i)

function Models() {
    const scene = useScene({
        camera: { position: [0, 0.7, -6], lookAt: [0, 0, 0], fov: 32 },
        sun: { direction: [0.4, -0.8, 0.7], color: "#ffffff", intensity: 1, shadows: false },
        ambient: { sky: "#ffffff", ground: "#ffffff", intensity: 0.35, occlusion: false },
        background: "#ff00ff",
    })
    useEffect(() => {
        if (!scene) return
        const dark = scene.mesh({ positions, indices, color: "#483628" })
        const light = scene.mesh({ positions, indices, color: "#a48e70" })
        const actors = [
            scene.spawn(dark, { position: [-1.42, 0, 0], castShadows: false }),
            scene.spawn(light, { position: [1.42, 0, 0], castShadows: false, brightness: 1 }),
        ]
        ;(globalThis as any).actorBrightnessProof = (gain: number) => {
            for (const actor of actors) actor.brightness = gain
            return actors.every((actor) => actor.brightness === gain)
        }
        return () => {
            delete (globalThis as any).actorBrightnessProof
            for (const actor of actors) actor.destroy()
            dark.destroy()
            light.destroy()
        }
    }, [scene])
    return null
}

mount(<Models />)
