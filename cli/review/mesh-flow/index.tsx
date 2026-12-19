import { useEffect } from "react"
import { mount, tex, useScene } from "oj"

// Two repeating 64 px pictures. The ring stays still while the ridges move through it.
function grey(value: (u: number, v: number) => number, mask = false) {
    const bytes = new Uint8Array(64 * 64 * 4)
    for (let i = 0; i < 4096; i++) {
        const c = Math.round(255 * value((i % 64 + 0.5) / 64, (Math.floor(i / 64) + 0.5) / 64))
        bytes.set([c, c, c, mask ? c : 255], i * 4)
    }
    return tex.pixels(64, 64, bytes).texture()
}

function Rings() {
    const scene = useScene({ camera: { position: [0, 4, 0.001], lookAt: [0, 0, 0] }, background: "#080b18", sun: false })
    useEffect(() => {
        if (!scene) return
        const mask = grey((u, v) => {
            const r = Math.hypot(u - 0.5, v - 0.5)
            return 0.65 * Math.exp(-(((r - 0.34) * 14) ** 2)) + 0.35 * Math.exp(-(((r - 0.32) * 64) ** 2))
        }, true)
        const noise = grey((u, v) => {
            const t = 2 * Math.PI
            return 0.55 + 0.3 * Math.sin(t * (2 * u + v) + 2 * Math.sin(t * v)) + 0.15 * Math.sin(t * (u - 4 * v))
        })
        const quad = {
            positions: [-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1],
            indices: [0, 2, 1, 0, 3, 2],
            uvs: [0, 0, 1, 0, 1, 1, 0, 1],
            unlit: true, texture: mask,
        }
        const fire = scene.mesh({ ...quad, color: "#ff842e", blend: "add", detail: { picture: noise, tiling: 2, flow: [0.23, -0.16] } })
        const ice = scene.mesh({ ...quad, color: "#39ccff", blend: "premultiplied", detail: { picture: noise, tiling: [2, 3], flow: [-0.19, 0.14] } })
        scene.spawn(fire, { position: [-1.1, 0, 0] })
        scene.spawn(ice, { position: [1.1, 0, 0] })
        ;(globalThis as any).pauseRings = (on: boolean) => { scene.paused = on }
    }, [scene])
    return null
}

mount(<Rings />)
