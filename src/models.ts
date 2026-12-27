/**
 * 3D models from a game's own .glb files, with no C# in the game.
 *
 *     const scene = useScene()
 *     const ghost = useModel("ghost.glb")
 *     useEffect(() => {
 *         if (scene && ghost) scene.spawn(ghost, { play: "ghost_idle" })
 *     }, [scene, ghost])
 *
 * A scene with no options already looks right: a camera looking at the origin, a
 * sun that casts soft shadows, light from the sky and the ground, and models
 * that cast and receive shadows. Every option turns one of those off or tunes
 * it, named as three.js and Unity name them, and each can change later through
 * the method of the same name: `scene.sun({ intensity: 0.3 })`.
 *
 * A cart has one scene at a time. Files resolve through assetUrl, so the name
 * means the same thing on the site and after `ojplay add`, and each file loads
 * once however many components ask for it. Everything is a handle into
 * OneJS.Models.ModelBridge, which glTFast backs; a host without glTFast gets an
 * error naming the package instead of a missing-type crash. Actors, lights and
 * loaded models die with the scene.
 */

import { useEffect, useMemo, useSyncExternalStore } from "react"
import { assetFile, assetInfo, assetShipped, assetUrl, loadAssetBytes, loadTexture, textureIdentity } from "./asset"
import { bridgeCall, bridgeHas } from "./bridge-call"
import { csHas } from "./cs-host"
import { LENT_TEXTURE, toRGBA, type ColorInput, type LentTexture, type Texture } from "onejs-react"
import { getCurrentRuntime } from "./runtime"
import { setActorPlacer, stillActors } from "./physics3d/actors"
import { arrayModels, modelUrls } from "./physics3d/sources"
import { fromQuat, toQuat } from "./physics3d/rotation"
import type { BakeItem } from "./light/bake"
import type { BakeOptionValues } from "./light/record"
import { sceneBaker } from "./light/scene-bake"
import { sha256 } from "./light/sha256"
import { fromBits, makeGpuParticles, type GpuParticles, type GpuParticlesOptions } from "./gpu-particles"

// Type-level redeclaration only, so dynamic host globals typecheck.
// eslint-disable-next-line no-shadow-restricted-names
declare const globalThis: any

export type Vec3 = [number, number, number]

/**
 * Which way something faces, in degrees: `yaw` turns it about the up axis,
 * `pitch` tips its front down, and `roll` tilts it about the way it faces.
 */
export interface Rotation {
    yaw: number
    pitch: number
    roll: number
}

/** A loaded model, ready to spawn. */
export interface Model {
    readonly id: number
    /** Animation clip names, as the file names them. */
    readonly clips: readonly string[]
    /** Height in the model's own units, before any spawn scale. */
    readonly height: number
    /** The joints its meshes hang on, as the file names them: what `actor.attachTo` takes. Empty for a model with none. */
    readonly joints: readonly string[]
    /** Its parts, each a node of the file that carries a mesh, by the node's name: what `actor.hide` and `actor.show` take. */
    readonly parts: readonly string[]
    /**
     * The picture its file carries (the first of its materials that has
     * one), null for none: the base for a look composed over it with
     * `tex.image` and `tex.composite`. The model's own, not a copy, so it
     * goes when the model is unloaded. A mesh model's is the texture
     * `scene.mesh` was given.
     */
    readonly texture: Texture | null
}

/** A list of numbers: a typed array, which crosses to Unity as its bytes, or a plain array. */
export type Numbers = Float32Array | readonly number[]

/**
 * What `scene.mesh` makes a model from. Every list is flat: positions three
 * numbers a vertex, indices three a triangle. A triangle shows the side that
 * `cross(b - a, c - a)` points to, as Unity's own meshes and oj's physics do.
 */
export interface MeshData {
    /** x, y and z a vertex, in the model's own units. */
    positions: Numbers
    /** Three a triangle, each a vertex's place in `positions`. A Uint16Array is half the bytes. */
    indices: Uint32Array | Uint16Array | readonly number[]
    /** x, y and z a vertex. Computed from the triangles when left out, and again on every `set`. */
    normals?: Numbers
    /** sRGB from 0 to 1, three or four a vertex (r, g, b, and a), multiplied into the model's `color`. */
    colors?: Numbers
    /** u and v a vertex, which a `texture` or a `splat` is read at. */
    uvs?: Numbers
}

/**
 * How often a texture repeats across a uv of 0 to 1: one number for both
 * directions, or u and v apart. A 64 m chunk with uvs from 0 to 1 and a
 * tiling of 8 repeats it every 8 m.
 */
export type Tiling = number | readonly [u: number, v: number]

/**
 * Up to four textures painted together by weights a vertex: grass, dirt, rock
 * and sand blended across a terrain, the vertex grid saying how much of each
 * and the textures carrying the detail inside it.
 */
export interface MeshSplat {
    /**
     * One to four pictures from `loadTexture`, each with its height in alpha
     * if `heightBlend` is used. A layer given as `{ picture, triplanar }` is
     * projected from the sides instead of read at the uvs (see MeshSplatLayer).
     */
    layers: readonly (Texture | MeshSplatLayer)[]
    /** One a layer a vertex, in the layers' order. They need not sum to 1: the shader divides by their sum. */
    weights: Numbers
    /** How often the layers repeat across a uv of 0 to 1. 1 by default. */
    tiling?: Tiling
    /**
     * 0 (the default) mixes the layers by the weights alone. Above 0, a layer
     * shows where its height (the picture's alpha) plus its weight comes within
     * this much of the highest, so stones stand out of the grass round them:
     * the smaller, the crisper the edge. Up to 1.
     */
    heightBlend?: number
    /**
     * Metres from the camera past which the layers are read blurrier, until a
     * repeat far off draws its picture's mean colour rather than its motif in a
     * grid across a far slope: two mips coarser each time the distance doubles.
     * 60 by default; 0 keeps every layer's detail however far. No extra reads.
     */
    fadeDistance?: number
    /**
     * How much the ground's brightness varies across the world, either way, in
     * patches about 40 m and 160 m across, so a stretch of ground is not one even
     * shade repeat after repeat. 0.15 by default, 0 for none, up to 1. No extra reads.
     */
    variation?: number
    /**
     * Its paint from a picture, over the weights: see `scene.splatPicture`. A mesh
     * can be given one later, and lose it, by `mesh.splatPicture`.
     */
    picture?: SplatPicture
    /**
     * Which byte of a dot in `picture.weights` paints each layer, 0 to 3, in the
     * layers' order; null for a layer the picture does not paint, which keeps its
     * share of `weights` while the others divide the rest. Each layer reads its own
     * place by default: the first byte 0, the second 1.
     */
    channels?: readonly (number | null)[]
    /**
     * Metres from the camera between which the picture gives way to `weights`:
     * `[90, 120]` shows it whole up to 90 m and not at all from 120 m, so a chunk
     * past that needs none. Left out, it shows however far.
     */
    pictureFade?: readonly [from: number, to: number]
}

/** What `scene.splatPicture` is made from, and what `set` changes: both row by row from uv (0, 0), u running along a row. */
export interface SplatPictureData {
    /** Four bytes a dot: how much of each of up to four layers (`splat.channels`). They need not sum to 255; four zeros leave a dot to the mesh's own `weights`. */
    weights: Uint8Array
    /** Four bytes a dot, sRGB and one unused: the ground's colour, in place of the mesh's `colors` wherever the picture paints. */
    colors?: Uint8Array
}

/** A picture splats are painted from, from `scene.splatPicture`. */
export interface SplatPicture {
    /** Dots along each side. */
    readonly size: number
    /** New dots, weights or colours or both: every mesh that shows it changes at once. What is left out stays. */
    set(data: Partial<SplatPictureData>): void
    /** Frees it. A mesh that still shows it is painted by its own weights again. */
    destroy(): void
}

/**
 * A splat layer projected onto the ground from the sides, above and the
 * front in world space, rather than read at the mesh's uvs: for ground too
 * steep for uvs laid flat, which stretch a picture down a cliff. Rock, say:
 * `layers: [grass, dirt, { picture: rock, triplanar: 4 }]`.
 */
export interface MeshSplatLayer {
    /** A picture from `loadTexture`. */
    picture: Texture
    /**
     * Metres one repeat of the picture spans, on every face whatever its
     * slope. The splat's `tiling` does not apply to it. A triplanar layer
     * costs three reads of its picture where a layer at the uvs costs one.
     */
    triplanar: number
}

export interface MeshModelOptions extends MeshData {
    /** The whole model's colour, white by default. An alpha below 1 draws it see-through. */
    color?: ColorInput
    /** A picture from `loadTexture`, tiled across the uvs under the colours. Needs `uvs`. */
    /**
     * A picture drawn across the mesh at its uvs, or a loop of them played as
     * a flipbook: `{ frames, seconds }` shows each picture in turn, once
     * through every `seconds` on the scene's clock, each cross-faded into the
     * next so the loop never steps. Water's ripples, a lava crust, a banner's
     * flutter. Needs `uvs`.
     */
    texture?: Texture | MeshFrames
    /** How often the texture repeats across a uv of 0 to 1. 1 by default. */
    tiling?: Tiling
    /** Up to four pictures painted by weights a vertex, in place of `texture`. Needs `uvs`. */
    splat?: MeshSplat
    /**
     * Cuts away every pixel whose alpha (the texture's, the colour's and the
     * vertex colours', multiplied) is below this, from 0 to 1: a leaf card is
     * a quad cut to a leaf's outline. Its shadow is cut the same. It draws
     * opaque, with no sorting, even where an alpha below 1 would draw it
     * see-through. Not with a splat, which has no alpha.
     */
    cutout?: number
    /**
     * Draws the back of every triangle too, and lights it with the normal as
     * given rather than turned round, so a foliage card whose normals bend out
     * from its crown looks the same from either side. Its shadow is cast by both.
     */
    twoSided?: boolean
    /**
     * Draws the mesh in its colour, texture and vertex colours alone, with no
     * sun, ambient, shadow or point light on it, as a .glb file's unlit
     * material draws: a glow, a sign, a spell. Fog still falls on it. From
     * runtime 1.10.
     */
    unlit?: boolean
    /**
     * How the mesh's colour meets what is behind it: `"alpha"`, the default,
     * blends by its alpha where that is below 1 and draws it opaque where it
     * is 1; `"add"` adds it, as light is, so it brightens what is behind and
     * never darkens it: sparks, beams, the glow round a spell. An added mesh
     * writes no depth, casts no shadow and is left out of `scene.bake`; its
     * alpha dims it, and fog fades it out rather than toward the fog's colour.
     * Usually with `unlit`. Not with a cutout, a splat or depthOnly. From
     * runtime 1.10.
     *
     * `"premultiplied"` adds the mesh's colour and dims what is behind it by
     * its alpha, so an alpha is a dial: 1 lays the mesh over what is behind
     * it, 0 adds it as `"add"` does, and between is between, while its colour
     * alone fades it out (black draws nothing at any alpha). The alphas of
     * `color` and of `colors` never multiply its colour: premultiply them
     * yourself. A picture's colour is multiplied by the picture's own alpha;
     * `"premultipliedTexture"` takes a picture whose colour is multiplied
     * already, so one picture can carry a dark heart that covers and a halo
     * that glows. Otherwise as `"add"`: no depth written, no shadow, left out
     * of `scene.bake`, and fog fades the added part out while it fogs the
     * covering part. From runtime 1.10.
     */
    blend?: "alpha" | "add" | "premultiplied" | "premultipliedTexture"
    /**
     * How far each vertex sways in the scene's wind, one a vertex, in the
     * model's own units at a wind strength of 1: 0 at a trunk's foot, about
     * 0.3 at a crown's rim. Moved on the GPU, so a wood of scattered copies
     * sways for nothing on the CPU, each copy at its own phase. See `scene.wind`.
     *
     * Or a tree's sway in layers, each one a vertex (`SwayLayers`): the trunk
     * bends, a limb swings, and a leaf flutters, each on its own beat. From
     * runtime 1.8.
     */
    sway?: Numbers | SwayLayers
    /**
     * How rough its surface is, from 0 to 1: 1 by default, which spreads the
     * sun's highlight too wide to see. Water or a wet road is about 0.15, a
     * worn metal 0.4. A see-through mesh's highlight is scaled by its alpha.
     * Settable after, as `mesh.roughness`.
     */
    roughness?: number
    /**
     * How metallic it is, from 0 to 1: 0 by default. A metal takes its colour
     * from what it reflects rather than from the light it scatters, so a
     * metallic mesh is darker than a plain one under the same sun. Settable
     * after, as `mesh.metallic`.
     */
    metallic?: number
    /**
     * How far the sun's light reaches round past where the surface turns away
     * from it, from 0 to 1: 0 by default, a hard shadow line. A leaf, moss or
     * skin lets light in past it, so a crown's cards turned from the sun stay
     * lit; about 0.5 for leaves. The sun only. Not with a splat. URP only.
     * Settable after, as `mesh.wrap`.
     */
    wrap?: number
    /**
     * How much of the sun shows through from behind, toward the eye, tinted by
     * the surface's colour, from 0 to 1: 0 by default. A leaf seen against the
     * sun glows; give it with `twoSided` and `cutout` for leaf cards. The sun
     * only. Not with a splat. URP only. Settable after, as `mesh.backLight`.
     */
    backLight?: number
    /**
     * The colour the sun shows through in, over the surface's own: white by
     * default. A yellow green such as `"#e6ff33"` is a leaf's. Settable after,
     * as `mesh.backLightColor`.
     */
    backLightColor?: ColorInput
    /**
     * How tightly the back light gathers round the line to the sun, from 1
     * to 16: 4 by default, a broad glow; 8 a tight one. Settable after, as
     * `mesh.backLightFocus`.
     */
    backLightFocus?: number
    /**
     * `[start, end]`: dithers a face away as it turns edge on to the eye, by
     * how squarely the triangle itself meets it (0 edge on, 1 face on), whole
     * above `end` and gone below `start`. A crown of leaf cards then shows no
     * dark lines where cards turn side on: about `[0.15, 0.35]`. By the
     * triangles, not the normals given. In the camera's view, not the
     * shadow's. Not with a splat. URP only. Settable after, as `mesh.edgeFade`,
     * and `[0, 0]` takes it off.
     */
    edgeFade?: [number, number]
    /**
     * `[start, end]` in metres: dithers away what stands right before the
     * camera, gone nearer than `start` and whole from `end`, by each pixel's
     * own distance. A follow camera inside a tree's crown then looks out past
     * the leaves at its lens, and the rest of the tree stays: about
     * `[0.8, 2.5]`. The shadow stays whole. Not with a splat. URP only. Ask
     * `scene.canNearFade` first: an older engine refuses it. Settable after,
     * as `mesh.nearFade`, and `[0, 0]` takes it off.
     */
    nearFade?: [number, number]
    /**
     * Metres over which a see-through mesh fades out where the world behind it
     * comes near: a lake's shore fades per pixel instead of ending on the
     * triangle where the water meets the beach, and mist thins where it lies
     * on a field. Only on a mesh whose `color` has an alpha below 1 or whose
     * `blend` is `"add"` or premultiplied, and not with a cutout or depthOnly.
     * URP only.
     */
    soften?: number
    /**
     * The colour a see-through mesh takes, alpha and all, where it is deep:
     * from its own colour at the surface to this one `metres` in (95% there),
     * along each pixel's ray, so a grazing look through shallow water counts
     * the long path it is. Lit like the rest of the mesh. Same limits as `soften`.
     */
    deepColor?: { color: ColorInput, metres: number }
    /** A picture that bends the light across the mesh: ripples, a road's grain, lava's crust. Needs `uvs`. URP only. */
    normalMap?: MeshNormalMap
    /** A shine from the scene's pictures, where its texture's alpha says: see `Shine`. Not with a splat. URP only. */
    shine?: Shine
}

/**
 * A normal map, from `loadTexture` or `tex`'s `normalMap()`, read as the data
 * it is. `scene.mesh({ ...plane, uvs, roughness: 0.15, normalMap: { picture:
 * waves, tiling: 0.25, scale: 0.6, flow: [0.03, 0.01] } })` is water. The
 * picture should tile seamlessly, since it repeats.
 */
/**
 * A model's shine: a picture of the scene's (`scene.shine`) looked up by the
 * way each pixel's surface faces the camera, so a glint runs over a blade as
 * the view turns, whatever the sun does. What games call a matcap. `"add"`
 * puts the add picture onto its lit colour, for weapons; `"multiply"`
 * multiplies it by twice the multiply picture, so mid grey changes nothing,
 * for armour. The model's picture's alpha says where it shines, white all of
 * it and black none, on an opaque model, whose alpha is otherwise unused; a
 * cut-out or see-through one shines all over. Actors of one model with
 * different `actor.shine` still draw together. URP only. From runtime 1.11.
 *
 *     scene.shine = { add: await loadTexture("streaks.png") }
 *     const sword = await loadModel("sword.glb", { shine: { mode: "add" } })
 */
export interface Shine {
    mode: "add" | "multiply"
    /** How much, from 0 to 1: 1 by default. */
    strength?: number
}

/**
 * The scene's two shine pictures, one each mode, read by every model given a
 * `shine`: small (64 by 64 is plenty), the top of the picture what faces up
 * on screen and its middle what faces the camera. Their bytes are read as
 * amounts, not colours: an add picture is mostly black with a few bright
 * streaks, a multiply picture mostly mid grey with bands. A mode with no
 * picture shines nothing.
 */
export interface ShinePictures {
    add?: Texture | null
    multiply?: Texture | null
}

export interface MeshNormalMap {
    picture: Texture
    /** How often it repeats across a uv of 0 to 1, its own, not the texture's. 1 by default. */
    tiling?: Tiling
    /** How far it bends the light, glTF's normal scale: 0 flat, 1 as drawn. 1 by default. */
    scale?: number
    /**
     * `[u, v]` uvs a second it slides by the scene's clock, before its tiling:
     * with uvs in metres, metres a second. Stands still while the scene is
     * paused. `[0, 0]` by default.
     */
    flow?: [number, number]
}

/**
 * A mesh's texture played as a flipbook: `texture: { frames, seconds: 2 }`.
 * The frames are pictures from `loadTexture` or `tex`, two or more, any
 * size; each repeats by the mesh's `tiling`. Stands still while the scene is
 * paused.
 */
export interface MeshFrames {
    frames: readonly Texture[]
    /** How long one time through all the frames takes. */
    seconds: number
}

/** The scene's waterline: see `scene.waterline`. */
export interface Waterline {
    /** The water's height, in metres: what is below it takes the colour. */
    y?: number
    /** The colour below it. */
    color?: ColorInput
    /** How far below it turns to the colour, from 0 to 1: 0.5 by default. */
    strength?: number
}

/** How a mesh model draws, fixed when it is made. */
export interface MeshDrawOptions {
    /**
     * Writes depth and no colour: it hides what is behind it without being
     * seen, as a shadow cut out of the world does. Drawn before the opaque
     * models so its depth is down first, it casts no shadow, and its colour
     * and alpha draw nothing.
     */
    depthOnly?: boolean
}

/**
 * A `set`: new positions, and anything else that changes. Indices left out
 * stay as they were. Normals, colours, UVs and a splat's weights come with
 * every set that changes the number of vertices, if the model was made with
 * them; otherwise they may be left out and stay.
 */
export type MeshUpdate = Pick<MeshData, "positions"> & Partial<Omit<MeshData, "positions">> & {
    /** A splat's new weights, one a layer a vertex: a path worn into the grass. */
    weights?: Numbers
    /** New sway, one a vertex, for a model made with `sway`, in the form it was made with. */
    sway?: Numbers | SwayLayers
}

/**
 * A tree's sway in layers, each one a vertex in the model's own units at a
 * wind strength of 1, and each 0 where it is left out. `scene.mesh({ ...tree,
 * sway: { trunk, limb, leaf, phase } })`.
 */
export interface SwayLayers {
    /**
     * How far the trunk bends it downwind: 0 at the foot, growing up the
     * trunk. A bent trunk keeps its length, so its crown sinks a little as it
     * leans, and a gust is a patch blowing across the ground, not one swell.
     */
    trunk?: Numbers
    /** How far a limb swings it, at a quicker beat than the trunk: 0 where a limb meets the trunk, more toward its tip. */
    limb?: Numbers
    /** How far a leaf flutters it along its normal, quicker still: a card's outer corners, with its stem at 0. */
    leaf?: Numbers
    /**
     * Its limb's place in the limb's beat, in turns, 0 to 1, held to 256ths
     * of a turn: the same number over one limb's wood and every card hung on
     * it moves them together, and a different one sets the next limb out of
     * step. Give a card the trunk and limb of the wood where it hangs, and
     * its root moves as that wood does.
     */
    phase?: Numbers
    /**
     * Its card's place in the leaf's beat, in turns, 0 to 1: the same number
     * over one card's corners flutters it whole, and a different one on the
     * next card sets it apart. 0 on wood.
     */
    leafPhase?: Numbers
}

/** A model made from arrays: spawned, scattered and made a collider like a loaded one. */
export interface MeshModel extends Model {
    /**
     * Redraws it, and every actor of it, with new vertices: a shadow or a trail
     * that changes each frame. Its buffers keep their room, so one that varies
     * between sizes stops allocating once it has seen the largest. A model that
     * became a physics collider keeps its shape and refuses.
     */
    set(data: MeshUpdate): void
    /**
     * Its colour, as given at creation until set: every actor and scattered
     * copy of it changes at once, for nothing a frame. An alpha that crosses 1
     * moves it between opaque and see-through; a cutout, depthOnly or added
     * mesh draws as it did. A baked light keeps the colour it was baked with.
     */
    color: ColorInput
    /** Its roughness, from 0 to 1, as `scene.mesh` took it. Every copy changes at once. */
    roughness: number
    /** Its metallic, from 0 to 1, as `scene.mesh` took it. Every copy changes at once. */
    metallic: number
    /** How far the sun's light wraps round it, from 0 to 1, as `scene.mesh` took it. Every copy changes at once. */
    wrap: number
    /** How much of the sun shows through it from behind, from 0 to 1, as `scene.mesh` took it. Every copy changes at once. */
    backLight: number
    /** The colour the sun shows through in, as `scene.mesh` took it. */
    backLightColor: ColorInput
    /** How tightly the back light gathers, from 1 to 16, as `scene.mesh` took it. */
    backLightFocus: number
    /** Where its faces fade as they turn edge on, `[0, 0]` for not at all. */
    edgeFade: [number, number]
    /** The metres from the camera it is gone below and whole from, `[0, 0]` for no fade. */
    nearFade: [number, number]
    /**
     * The picture its splat is painted from, or null for none, when its own
     * weights paint it. The first one set after the mesh was made fades in over
     * 0.3 seconds; one set in another's place shows at once.
     */
    splatPicture: SplatPicture | null
    /** Frees it. One with a copy still in the world stays, and says so: destroy its actors first. */
    destroy(): void
}

/**
 * The scene as a texture, for a program to read: `textures={{ scene: scene.texture }}`.
 * While any program reads it, the scene draws only into it, and not to the screen.
 */
export type SceneTexture = LentTexture

/**
 * The scene's distances as a texture, for a program to read:
 * `textures={{ depth: scene.depth }}`. Its red channel is metres.
 */
export type SceneDepth = LentTexture

/**
 * One copy in a scatter. y, yaw, pitch and roll (degrees, as an actor's
 * rotation is) and scale default to 0, 0, 0, 0 and 1.
 */
export interface ScatterCopy {
    x: number
    y?: number
    z: number
    yaw?: number
    /** Tips its front down: a rock settled into a slope. */
    pitch?: number
    /** Tilts it about the way it faces. */
    roll?: number
    scale?: number
    /** Multiplied into its colour, as vertex colours are: one shape a little darker, greener or redder than the next. */
    tint?: ColorInput
}

/** How a scatter's copies are given and drawn. */
export interface ScatterOptions {
    /**
     * Numbers a copy in a Float32Array: 5 (x, y, z, yaw, scale), the default,
     * or 10 (x, y, z, yaw, pitch, roll, scale, then r, g and b in sRGB from 0
     * to 1, a tint multiplied into its colour).
     */
    stride?: 5 | 10
    /** Metres from the camera to a copy's foot within which it is not drawn. 0 by default. */
    from?: number
    /** Metres from the camera past which a copy is not drawn. Infinity by default. */
    to?: number
    /**
     * Metres across which a copy dithers in or out, centred on `from` and on
     * `to`. A near mesh with `{ to: 140, fade: 12 }` and a far one with
     * `{ from: 140, fade: 12 }` share every pixel between them, so they swap
     * copy by copy with nothing drawn twice. 0 by default: a hard edge.
     */
    fade?: number
    /** Whether the copies cast shadows. On by default; a far scatter past the shadows' reach gains nothing by casting. */
    castShadows?: boolean
    /** Whether shadows fall on the copies. On by default. */
    receiveShadows?: boolean
}

/**
 * The scene's wind, which moves every mesh made with `sway`. Each part left
 * out keeps what it was; a scene starts with a breeze along +x.
 */
export interface WindOptions {
    /** The way it blows over the ground, as x and z. Any length but 0. */
    direction?: readonly [x: number, z: number]
    /** How far it pushes: 1 moves a vertex by its sway, 0 stills everything. */
    strength?: number
    /** How much a slow swell passing along the wind adds and takes away, from 0 to 1. */
    gust?: number
}

/** Copies of a model that never move, from `scene.scatter`. */
export interface Scatter {
    readonly count: number
    /** Whether the copies cast shadows. Settable. */
    castShadows: boolean
    /** Whether shadows fall on the copies. Settable. */
    receiveShadows: boolean
    /**
     * False skips every draw of the copies, shadows included, until it is set
     * true again: a batch out of view or range is hidden for nothing and
     * shown again without being made again. True by default.
     */
    visible: boolean
    destroy(): void
}

export interface SpawnOptions {
    position?: Vec3
    /** Which way it faces; any part left out is 0. */
    rotation?: Partial<Rotation>
    /** Shorthand for `rotation: { yaw }`. */
    yaw?: number
    /** 1 is the model's own size. */
    scale?: number
    /** How fast its clips and its dissolve play. 1 by default, 0 holds them. */
    speed?: number
    /** A clip to start looping straight away. */
    play?: string
    /** Whether it casts a shadow. On by default. */
    castShadows?: boolean
    /** Whether shadows fall on it. On by default. */
    receiveShadows?: boolean
    /** A colour the whole of it is multiplied by. White by default, which changes nothing. */
    tint?: ColorInput
    /** A colour added to it after its light: see `actor.flash`. Black by default, which changes nothing. */
    flash?: ColorInput
    /** How much of its model's shine it has: see `actor.shine`. 1 by default. */
    shine?: number
    /** Its own light, in place of the scene's ambient and baked light: see `actor.light`. */
    light?: ActorLight | null
    /** Up to four colours painted through its model's `colorMask`. */
    colors?: readonly ColorInput[]
    /** A texture drawn on it in place of its model's own: see `actor.texture`. */
    texture?: Texture | null
    /** Parts of its model it starts without, by name: see `actor.hide`. */
    hide?: readonly string[]
    /**
     * Never moves: `scene.bake` bakes light into it, and its shadow and bounce
     * onto the rest. The actor of a physics body that is neither dynamic nor
     * kinematic is static without it. One moved anyway keeps its light until
     * the next bake.
     */
    static?: boolean
}

/**
 * How `scene.bake` bakes, each optional; with none, 2 bounces, 256 samples,
 * no extra occlusion and 24 texels a metre. A saved file is current only for
 * the options it was baked with.
 */
export type BakeOptions = Partial<BakeOptionValues>

/**
 * How a bake ended: `"loaded"` its named file was current and is showing,
 * `"baked"` it baked here, `"failed"` it could not, which the console says,
 * `"stopped"` a later bake, `scene.clearLight` or the scene going ended it
 * unfinished.
 */
export type BakeResult = "loaded" | "baked" | "failed" | "stopped"

/** A bake under way, from `scene.bake`. */
export interface Bake {
    /** From 0 to 1. */
    readonly progress: number
    /**
     * Resolves once the bake ends, to how it ended: once the light is
     * finished or loaded, and also when it fails or stops.
     *
     *     if (await light.done === "baked") console.log("lit")
     */
    readonly done: Promise<BakeResult>
}

export interface DissolveOptions {
    /** Where to fade to: 1 is gone, 0 is whole. 1 by default. */
    to?: number
    /** How long it takes. 0.8 by default. */
    seconds?: number
}

/** One copy of a model in the world. */
export interface Actor {
    readonly id: number
    readonly model: Model
    /** Where it stands. Assign a new one to move it; the array read back is frozen. */
    position: Vec3
    /** Which way it faces. Assign it to turn it; any part left out is 0. */
    get rotation(): Readonly<Rotation>
    set rotation(rotation: Partial<Rotation>)
    /** Shorthand for `rotation.yaw`: turning it this way keeps its pitch and roll. */
    yaw: number
    /** 1 is the model's own size. */
    scale: number
    /**
     * How fast its clips and its dissolve play: 1 as authored, 0.25 slow motion,
     * 0 held where they are. `scene.paused` holds every actor without changing this.
     */
    speed: number
    castShadows: boolean
    receiveShadows: boolean
    /**
     * A colour the whole of it is multiplied by: white, the default, draws it
     * as its file has it, `"#b3b3b3"` a third darker. Actors of one model with
     * different tints still draw together.
     */
    tint: ColorInput
    /**
     * A colour added to it after its light, where a tint can only multiply:
     * black, the default, adds nothing, and white makes it as bright as it can
     * be. A body struck flashes white for a frame or two, a cursed one glows a
     * faint green. Fog falls over it, and actors of one model with different
     * flashes still draw together. From runtime 1.10.
     *
     *     enemy.flash = "#ffffff"
     *     setTimeout(() => { enemy.flash = "#000000" }, 80)
     */
    flash: ColorInput
    /**
     * How much of its model's shine it has, from 0 to 1: 1, the default, is
     * all of it, and 0 none, so a rusted blade among bright ones shines less.
     * Actors of one model with different shine still draw together. Changes
     * nothing on a model loaded without a `shine`. From runtime 1.11.
     */
    shine: number
    /**
     * Its own light, which lights it alone: an ambient colour from every side
     * and one directional light, in place of the scene's ambient, its baked
     * light and its probes. Set it each frame from what is round it, as the
     * colour of the floor under its feet, and a body walking through a dungeon
     * is lit as each room is, for one call a frame. The scene's sun and point
     * lights still fall on it, so a scene lit this way usually has no sun.
     * The light wraps softly past the side facing it rather than ending on a
     * line, and gives no shine. `null`, the default, gives it back to the
     * scene. From runtime 1.10.
     *
     *     hero.light = { ambient: "#3a3026", color: "#a88a60", direction: [0.2, -1, 0.1] }
     */
    light: ActorLight | null
    /**
     * Up to four colours painted through its model's `colorMask`: the first
     * where the mask is red, then green, blue and its alpha. Each is
     * multiplied into the model's picture, so paint what a colour will cover
     * in grey. One left out is white, and an empty list clears them. Throws
     * for a model loaded without a mask. Packed models use the mask each
     * material carries.
     *
     *     const villager = await loadModel("villager.glb", { colorMask: "villager.mask.png" })
     *     const tom = scene.spawn(villager, { colors: ["#7a4b2a", "#2f4f6f"] })
     *     tom.colors = ["#a03020", "#2f4f6f"]
     */
    colors: readonly ColorInput[]
    /**
     * A picture drawn on it in place of the one its model's file carries, laid
     * out as that one is: a look composed at run time, gear painted into the
     * body's regions. Null, the default, draws the file's own. Actors wearing
     * the same picture share a material for each original material. Packed
     * pictures are used directly, and other pictures share a mipmapped copy.
     * `tint` and `colors` apply over the picture. Setting this replaces all
     * material overrides.
     * Throws for a mesh model, whose texture `scene.mesh` gives.
     *
     *     const look = await loadTexture("looks/smith.png")
     *     const tom = scene.spawn(villager, { texture: look })
     *     tom.texture = null                  // back to the file's own
     */
    texture: Texture | null
    /**
     * Replaces the picture on the ModelLit materials with this exact original
     * name. Null restores their authored pictures. Other materials keep their
     * current pictures. This leaves the last whole-actor `texture` value alone.
     */
    setTexture(texture: Texture | null, options: { material: string }): void
    /**
     * Hangs it on a joint of another actor, which then carries it through
     * every pose: a hat on a head, a tool in a hand. Its `position`,
     * `rotation` and `scale` are measured from the joint from then on, and
     * start at what is given here (the joint itself, unturned, at its own
     * scale, for what is left out). It is destroyed with the actor that
     * carries it. Throws for a joint the other's `model.joints` does not have.
     *
     *     hat.attachTo(tom, "head", { position: [0, 0.12, 0] })
     */
    attachTo(to: Actor, joint: string, at?: { position?: Vec3, rotation?: Partial<Rotation>, scale?: number }): void
    /** Takes it off the joint it is attached to and leaves it where it stood in the world, its own again. Nothing for one not attached. */
    detach(): void
    /**
     * Stops drawing one of its model's parts on this actor: a sleeve, a
     * skirt, a tool in the file. The part casts no shadow and costs nothing
     * until it is shown again. Throws for a name `model.parts` does not have,
     * and for no name, since an actor has no whole to hide: destroy or
     * dissolve it instead.
     */
    hide(part: string): void
    /** Draws a part `hide` took away. */
    show(part: string): void
    /** Plays a clip, crossfading over `fade` seconds (0.15 by default). Loops unless told not to. */
    play(clip: string, options?: { loop?: boolean, fade?: number }): void
    /**
     * Fades it out with a glowing edge, or back in with `{ to: 0 }`, resolving
     * when it gets there. A pause holds the fade and the promise waits for it.
     */
    dissolve(options?: DissolveOptions): Promise<void>
    /**
     * Where a point `lift` units above the actor is on screen, in window pixels
     * like a pointer event's x and y: put a label there with position absolute.
     * `lift` defaults to the top of the model at its current scale.
     * Null when it is behind the camera.
     */
    screenPoint(lift?: number): { x: number, y: number } | null
    destroy(): void
}

export interface PointLightOptions {
    position: Vec3
    /** White by default. */
    color?: ColorInput
    intensity?: number
    /** How far it reaches, in world units. */
    range?: number
}

/** An actor's own light: see `actor.light`. */
export interface ActorLight {
    /** The light from every side, as the scene's ambient is. */
    ambient: ColorInput
    /** The directional light's colour: a surface facing it is lit this plus the ambient. */
    color: ColorInput
    /** Multiplies `color`. 1 by default. */
    intensity?: number
    /** The way it shines, as the sun's `direction` is: `[0, -1, 0]` straight down. */
    direction: Vec3
}

/** A light shining in every direction from one point. */
export interface PointLight {
    readonly id: number
    position: Vec3
    color: ColorInput
    intensity: number
    range: number
    destroy(): void
}

export interface CameraOptions {
    position?: Vec3
    lookAt?: Vec3
    /** Vertical field of view, in degrees. */
    fov?: number
    /**
     * Degrees the camera turns about the line it looks along, after it looks
     * at `lookAt`: anticlockwise as seen from behind it, so the picture turns
     * clockwise. 0 by default. A shake's twist, or a bank into a turn. From
     * runtime 1.10.
     */
    roll?: number
}

/** The sun: a directional light shining along `direction`, casting soft shadows unless `shadows` is false. */
export interface SunOptions {
    direction?: Vec3
    color?: ColorInput
    intensity?: number
    /**
     * `true` (the default) casts soft shadows to 50 m, `false` none, and an
     * object tunes them: a world seen from high up, or far across, wants them
     * to reach further than the default does.
     *
     *     scene.sun({ shadows: { distance: 150, cascades: 4 } })
     */
    shadows?: boolean | SunShadows
}

/**
 * How far and how sharp the sun's shadows are. Each one left out is what the
 * game's host ships: 50 m, 2 cascades, "high" and 2048 on play.onejs.com.
 */
export interface SunShadows {
    /** Metres from the camera that realtime shadows reach, fading out over the last stretch. */
    distance?: number
    /** 1 to 4. More keeps shadows sharp near the camera across a long distance, at one more shadow pass each. */
    cascades?: 1 | 2 | 3 | 4
    /** `"hard"`, or how wide a soft edge is filtered: `"low"` (3x3), `"medium"` (5x5), `"high"` (7x7). */
    softness?: "hard" | "low" | "medium" | "high"
    /** The shadow map's size in pixels, shared by the cascades. */
    resolution?: 1024 | 2048 | 4096
}

/** Light from everywhere: `sky` from above fading to `ground` from below, like three.js's HemisphereLight. */
export interface AmbientOptions {
    sky?: ColorInput
    ground?: ColorInput
    intensity?: number
    /**
     * The soft shadow the ambient light leaves in corners and where things
     * meet, worked out from the screen each frame. `true`, the default, draws
     * it as the host is set to; `false` draws none, for a scene whose light is
     * painted or baked in; and `{ intensity, radius }` sets how dark it is (0
     * to 4) and how far from a corner it reaches, in metres. Each left out of
     * the object keeps the host's. From runtime 1.10.
     *
     *     useScene({ ambient: { occlusion: false } })
     *     scene.ambient({ occlusion: { intensity: 0.5, radius: 0.25 } })
     */
    occlusion?: boolean | AmbientOcclusion
}

/** How dark the ambient occlusion is, from 0 to 4, and how far it reaches, in metres. */
export interface AmbientOcclusion {
    intensity?: number
    radius?: number
}

/**
 * A sky behind the world: a gradient from the horizon up to `top` and down to
 * `bottom`, the sun's disc where the scene's sun shines from, in its colour,
 * and stars. Every field defaults, so `scene.sky()` is a clear day.
 */
export interface SkyOptions {
    top?: ColorInput
    horizon?: ColorInput
    /** Below the horizon. The horizon's colour when left out. */
    bottom?: ColorInput
    /** The disc: `size` degrees across, with a glow reaching `glow` degrees out. `false` for none. */
    sun?: { size?: number, glow?: number } | false
    /** From 0, none, to 1. */
    stars?: number
}

/**
 * What shiny surfaces reflect. `"sky"`: a mesh or a model with a low `roughness` shows the
 * scene's sky, its gradient, the sun's glow and the fog's haze the way it faces, a mirror sharply
 * and a rough surface barely. `false`, the default, keeps the look every scene had before: one
 * flat colour, the ambient's average, in every direction. `"world"`, the world around a surface,
 * is not built yet.
 */
export type Reflections = "sky" | false

/**
 * Fog over the world, in the sky's horizon colour or else the background's unless given one.
 * It starts `near` metres from the camera in every mode.
 */
export interface FogOptions {
    color?: ColorInput
    near?: number
    /** Where linear fog is whole. Exp and exp2 have no end, and keep it for a return to linear. */
    far?: number
    /**
     * `"linear"`, the default, ramps from `near` to `far`. `"exp"` and `"exp2"` thicken without
     * end by `density` along each pixel's ray, exp2 holding the near ground clearer and closing
     * in harder: the share of fog `d` metres past `near` is `1 - exp(-density * d)`, squared
     * inside the exponent for exp2.
     */
    mode?: "linear" | "exp" | "exp2"
    /** Exp and exp2, a metre. Unless given, what makes the fog 95% whole at `far`, as linear is whole there. */
    density?: number
    /**
     * Exp and exp2 only: height fog, thick in valleys and thin on the ridges and in the sky
     * above them, `false` for none. Its density is `density` at `base` metres up and falls by
     * e every `thickness` metres above (rises below), and the sky takes the haze along each
     * ray to infinity, so the land and the sky meet in one colour.
     */
    height?: FogHeight | false
}

/** Where height fog's density is `density` (`base`, metres up), and the metres it takes to fall by e. */
export interface FogHeight {
    base?: number
    thickness?: number
}

export interface SceneOptions {
    camera?: CameraOptions
    /** `false` is a scene with no sun. */
    sun?: SunOptions | false
    ambient?: AmbientOptions
    /** The colour behind the world. */
    background?: ColorInput
    /** A sky behind the world instead of the background colour. */
    sky?: SkyOptions | false
    /** What shiny surfaces reflect: `false`, the ambient's flat colour, unless given `"sky"`. */
    reflections?: Reflections
    /** The pictures models given a `shine` read: none unless given. */
    shine?: ShinePictures | null
    /** Off unless asked for. */
    fog?: FogOptions | false
    /** What moves a mesh made with `sway`: a breeze along +x unless given. */
    wind?: WindOptions
}

export interface Scene {
    spawn(model: Model, options?: SpawnOptions): Actor
    /**
     * A model made from arrays, such as a terrain from `rng.noise`, spawned
     * like a loaded one. It goes with the scene.
     *
     *     const land = scene.mesh({ positions, indices, color: "#6b8f4e" })
     *     scene.spawn(land)
     *
     * `{ depthOnly: true }` makes one that hides what is behind it and draws
     * nothing itself.
     */
    mesh(data: MeshModelOptions, options?: MeshDrawOptions): MeshModel
    /**
     * A small square picture of a splat's weights, and of the ground's colour if
     * given, laid across a mesh's uvs of 0 to 1. Weights a vertex can only change
     * from one vertex to the next, so where a path crosses a grid 2 m wide its
     * edge is drawn in teeth; a picture is as fine as its dots.
     *
     *     const picture = scene.splatPicture({ size: 129, weights, colors })
     *     scene.mesh({ ...chunk, splat: { layers, weights: byVertex, picture, pictureFade: [90, 120] } })
     *
     * `size` is the dots along a side, 2 to 513, the outer ones on the mesh's
     * edges: give two neighbours the same dots along the edge they share, and no
     * seam shows. Several meshes can show one picture. It costs one texture read
     * a pixel, and a second with colours. It goes with the scene.
     */
    splatPicture(data: SplatPictureData & { size: number }): SplatPicture
    /**
     * Copies of a model that never move: a forest, rocks, grass. Far cheaper
     * than spawning each, and with nothing an actor has: no collider, no pick,
     * no animation. `copies` is a list of `{ x, z }` (y, yaw, pitch, roll, scale
     * and tint too, if wanted), or a Float32Array of x, y, z, yaw and scale a
     * copy (ten numbers with `{ stride: 10 }`). A model with a skinned mesh is
     * refused, since its copies could never move.
     *
     *     const forest = scene.scatter(pine, trees)
     *     const near = scene.scatter(oak, oaks, { to: 140, fade: 12 })
     *     const far = scene.scatter(oakFar, oaks, { from: 140, fade: 12 })
     */
    scatter(model: Model, copies: readonly ScatterCopy[] | Float32Array, options?: ScatterOptions): Scatter
    /**
     * The scene drawn into a texture instead of the screen, for a program to
     * read: a colour grade, a blur, an outline over the whole world.
     *
     *     <ShaderProgram program={grade} textures={{ scene: scene.texture }}
     *         style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }} />
     *
     * The first program that reads it points the camera at it, and the last to
     * stop gives the scene back to the screen, so it costs nothing until read.
     * While read, the scene is only where a program draws it. Each frame it is
     * drawn just before the programs are, so they read this frame's picture.
     */
    readonly texture: SceneTexture
    /**
     * How far each pixel's surface is, for a program to read beside
     * `scene.texture`: mist that thickens with distance, depth of field,
     * outlines.
     *
     *     <ShaderProgram program={mist}
     *         textures={{ scene: scene.texture, depth: scene.depth }} />
     *
     * Its red channel is the distance in metres from the camera to the
     * opaque surface along the pixel's ray, not the eye's z, so a pixel's
     * point is `eye + ray * depth`. Where nothing was drawn it reads the
     * camera's far distance. See-through things are not in it. Read with
     * `scene.texture`, both are this frame's; read alone, it is the frame
     * before. It costs nothing until read, and one full-screen pass while
     * read. Drawn on URP only: elsewhere a program reads nothing.
     */
    readonly depth: SceneDepth
    /**
     * A game's own particles, simulated and drawn on the graphics card from
     * one WGSL source: thousands of sparks, embers and smoke that move by a
     * compute shader each step, and are drawn into the scene's picture after
     * its opaques and before the programs that read `scene.texture`.
     *
     *     const pass = scene.gpuParticles({ wgsl, slots: 8192, stride: 48, uniformBytes: 80 })
     *     pass.ready.catch(() => useMeshEffect())
     *
     * WebGPU only, and drawn only while a program reads `scene.texture`. See
     * `GpuParticlesOptions` for the source's bindings, and `GpuParticles` for stepping.
     */
    gpuParticles(options: GpuParticlesOptions): GpuParticles
    /** Whether this engine has a mesh's `nearFade`. */
    readonly canNearFade: boolean
    /** Whether this engine has `turnJoints` and `readJoints`. */
    readonly canTurnJoints: boolean
    /**
     * Turns joints of any actors on top of what their clips do, for this frame
     * only: a cape that swings, a head that looks at somebody. One array for
     * all of them, six numbers a turn: the actor's `id`, the joint's place in
     * `model.joints`, and a quaternion x, y, z, w.
     *
     *     const cape = model.joints.indexOf("cape_01")
     *     turns.set([actor.id, cape, q.x, q.y, q.z, q.w], at)
     *     if (scene.canTurnJoints) scene.turnJoints(turns)
     *
     * A turn is about the joint's origin and in the actor's own frame: x to its
     * right, y up, z ahead, however it faces in the world. Parents turn before
     * what hangs on them, which is carried along and then takes its own turn, so
     * each joint of a chain is given only its own bend. What is attached to a
     * joint goes with it. Call it every frame: a joint left out is as its clip
     * has it. Several calls in a frame add up, the last winning for a joint. An
     * actor out of sight is left alone. Does nothing without `canTurnJoints`.
     */
    turnJoints(turns: Float32Array): void
    /**
     * Where joints are and how they face as the clips have them, without the
     * turns of `turnJoints`, as the last frame drawn had them: what a swing is
     * worked out from. Two numbers an ask, the actor's `id` and the joint's place
     * in `model.joints`; seven an answer into `out`, x, y, z and a quaternion
     * x, y, z, w, in the actor's own frame, in metres with its scale counted in.
     * All zeros for an actor or a joint that is not there, and without
     * `canTurnJoints`. Ask for many in one call. Returns `out`.
     */
    readJoints(asks: Float32Array, out: Float32Array): Float32Array
    pointLight(options: PointLightOptions): PointLight
    /**
     * Bakes the light that bounces round the scene into its static actors and
     * scattered copies: the sky and the ground of the ambient, and the sun's
     * bounce, so a doorway darkens and a red wall tints the floor beside it.
     * Everything else takes that light where it stands, as it moves. The sun's
     * own light and shadows stay live.
     *
     *     scene.bake("room.light.png")
     *
     * The name is a path from the cart's root ending in `.light.png`.
     * Named, it loads that light file from the cart when it was baked for
     * this scene, and bakes here when the file is missing or out of date,
     * saying so on the console, where the editor offers to save it. With no
     * name it bakes here every time: the call for a level made at runtime.
     *
     * It bakes beside the game, a little each frame: moving things are lit
     * within a few frames, the static ones from a quick draft, then finished.
     * Bake again after changing what is static, the sun or the ambient: the
     * light showing stays until the new one is ready, unless what is static
     * changed.
     *
     *     scene.bake("yard.light.png", { bounces: 3, occlusion: 0.5 })
     *
     * - `bounces`: times light bounces before it stops, 0 to 8: 0 is the sky
     *   and the sun's light off the first thing it meets; more carries the
     *   sky's light on round corners and under cover, a little slower. 2.
     * - `samples`: paths a texel, 1 to 4096: more is smoother and slower. 256.
     * - `occlusion`: extra darkening in corners and where things touch, within
     *   a metre, 0 to 1. 0.
     * - `detail`: texels a metre. Kept by using more of the light's 4 pages,
     *   lowered past them, which the console says. 24.
     */
    bake(name?: string, options?: BakeOptions): Bake
    /** Bakes here every time, with these options. */
    bake(options: BakeOptions): Bake
    /** Takes the baked light away, stopping a bake under way: the scene keeps its ambient light. */
    clearLight(): void
    /** The actor under a point in window pixels (a pointer event's x and y), or null. */
    pick(x: number, y: number): Actor | null
    /** Moves the camera. Changes only what it names. */
    camera(options: CameraOptions): void
    /** Changes the sun, only what it names, or `false` to put it out. */
    sun(options: SunOptions | false): void
    /** Changes the ambient light, only what it names. */
    ambient(options: AmbientOptions): void
    /** Changes the colour behind the world, and the fog's unless the fog has its own. */
    background(color: ColorInput): void
    /** Changes the fog, only what it names, or `false` to clear it. */
    fog(options: FogOptions | false): void
    /**
     * Below a height, turns everything the scene draws toward a colour: a clean
     * line where water meets a body wading in it, whatever the water's alpha,
     * and the water's colour on what lies under it. Changes only what it
     * names, so a rising flood is `scene.waterline({ y })` each frame; the
     * first call gives `y` and `color`. `false` takes it away.
     *
     *     scene.waterline({ y: 1.3, color: "#1d4a44", strength: 0.6 })
     */
    waterline(options: Waterline | false): void
    /**
     * Changes the wind, only what it names. A mesh made with `sway` moves in
     * it, leaning downwind and swinging about the lean.
     *
     *     scene.wind({ direction: [1, 0.4], strength: 1.5, gust: 0.5 })
     */
    wind(options: WindOptions): void
    /**
     * A sky behind the world, changing only what it names, or `false` for the
     * background colour again. `scene.sky()` is a clear day.
     *
     *     scene.sky({ top: "#0b1a3a", horizon: "#f4a261", sun: { size: 2 } })
     *
     * With fog, the horizon fades into the fog's colour, and fog given no
     * colour of its own takes the sky's horizon, so the ground and the sky meet.
     */
    sky(options?: SkyOptions | false): void
    /**
     * What shiny surfaces reflect. `"sky"` shows the scene's sky in them while it has one;
     * `false`, the default, is the ambient's flat colour, as scenes had before runtime 1.8.
     *
     *     scene.reflections = "sky"
     */
    reflections: Reflections
    /**
     * The pictures every model given a `shine` reads, one each mode: see
     * `Shine` and `ShinePictures`. `null`, the default, shines nothing. From
     * runtime 1.11.
     *
     *     scene.shine = { add: streaks, multiply: bands }
     */
    shine: ShinePictures | null
    /**
     * Holds every actor's clips and dissolves where they are, for a pause menu.
     * Each actor keeps its own `speed` for when the scene goes again. The camera
     * and lights are not touched.
     */
    paused: boolean
    /**
     * How fast everything the scene runs by itself goes: every actor's clips
     * and dissolves, on top of each actor's own `speed`, and the wind. 1 by
     * default, 0.25 slow motion, 0 held. `paused` holds the scene without
     * changing this, and a frame callback still gets real time.
     */
    speed: number
    /** The live actors, as a copy: destroying them while iterating it is fine. */
    readonly actors: readonly Actor[]
    /**
     * What the last frame drew, for a cart measuring itself: its draw calls and
     * its set-pass calls (each a change of shader pass), everything on screen
     * counted, the UI's too. Read-only. The first read starts the count, so it
     * is null until a frame has been counted, and on a host too old to count.
     */
    readonly drawCounts: { readonly draws: number; readonly setPasses: number } | null
}

/** What a scene is when an option is left out. */
export const SCENE_DEFAULTS = deepFreeze({
    camera: { position: [0, 4, -8] as Vec3, lookAt: [0, 0, 0] as Vec3, fov: 50 },
    // Down and away from the default camera, a little from the left: shadows fall toward the
    // back right, where they read without hiding what cast them.
    sun: { direction: [-0.32, -0.77, 0.56] as Vec3, color: "#fff4d6", intensity: 1.2, shadows: true },
    ambient: { sky: "#b8c6d9", ground: "#4a443d", intensity: 0.9 },
    background: "#14181d",
    fog: { near: 10, far: 40, mode: "linear" as const },
    wind: { direction: [1, 0] as [number, number], strength: 1, gust: 0.3 },
    sky: { top: "#2f6fd6", horizon: "#cfe6f7", sun: { size: 2, glow: 12 }, stars: 0 },
    reflections: false as Reflections,
    pointLight: { color: "#ffffff", intensity: 1, range: 10 },
})

// Frozen because the container's oj outlives one cart: a cart that wrote to a default
// would otherwise change the scene every later cart gets.
function deepFreeze<T extends object>(value: T): T {
    for (const v of Object.values(value)) if (typeof v === "object" && v !== null) deepFreeze(v)
    return Object.freeze(value)
}

/**
 * A position as a handle keeps it: a copy, frozen, so `actor.position[1] += 5` cannot
 * change what the getter reports without moving the actor. The setter is the one way to move.
 */
function vec3(p: Readonly<Vec3>): Vec3 {
    return Object.freeze([p[0], p[1], p[2]]) as unknown as Vec3
}

// the one live scene

/**
 * The scene that is live, and the runtime that made it. ModelBridge holds one
 * world, so a second scene would take over the first one's camera and lights,
 * and unmounting either would destroy everything both had made.
 */
let live: { dispose: () => void, runtime: unknown } | null = null
const backdropListeners = new Set<() => void>()
function setLive(next: typeof live) {
    live = next
    for (const l of backdropListeners) l()
}

/**
 * Bumped whenever a scene goes. ModelBridge destroys every loaded model with it, so a
 * Model from an earlier generation names nothing, and the load cache starts over.
 */
let generation = 0
const loads = new Map<string, Promise<Model>>()
interface PackLoad {
    /** Every name the game asked for it by. */
    names: Set<string>
    directory: string
    textures: string | undefined
    assets: Promise<object>
    /** How often it was asked for, so an unload that waited knows it was wanted again. */
    asks: number
    /** Set once loaded: frees all of it and answers "", or frees nothing and answers what uses it. */
    free: (() => string) | null
}
/** By the pack's SHA-256. */
const packLoads = new Map<string, PackLoad>()
/** Models unload freed, by the name they were loaded by. Their handles name nothing now. */
const freedModels = new WeakMap<Model, string>()
const packedModelIdentity = new WeakMap<Model, { name: string, sha: string }>()
const generationOf = new WeakMap<Model, number>()
// The name each file model was loaded by, as the cart gave it: what a light record calls it.
const modelNames = new WeakMap<Model, string>()
// What a scene.mesh model is made of now, as bytes: what a light record hashes for it.
const meshBytes = new WeakMap<Model, () => Uint8Array>()

/** Gives OneJS a scene.mesh model's triangles again where it holds none, before a bake reads them. */
const bakeReads = new WeakMap<Model, () => void>()

/** The arrays one write of a scene.mesh model takes, null for each left out. */
interface MeshStreams {
    positions: Float32Array
    indices: Uint32Array | Uint16Array | null
    normals: Float32Array | null
    colors: Float32Array | null
    uvs: Float32Array | null
    weights: Float32Array | null
    sway: Float32Array | null
}

/** The streams with the cart's own arrays copied, and the ones converted from its lists as they are. */
function ownStreams(s: MeshStreams, d: MeshUpdate, weights: unknown, sway: unknown): MeshStreams {
    const own = <T extends Float32Array | Uint32Array | Uint16Array>(typed: T | null, given: unknown): T | null => typed !== null && typed === given ? typed.slice() as T : typed
    return {
        positions: own(s.positions, d.positions)!, indices: own(s.indices, d.indices), normals: own(s.normals, d.normals),
        colors: own(s.colors, d.colors), uvs: own(s.uvs, d.uvs), weights: own(s.weights, weights), sway: own(s.sway, sway),
    }
}

/** A set's streams with what it left out from the mesh's first: its indices, and the rest while it has as many vertices. */
function refilled(s: MeshStreams, first: MeshStreams): MeshStreams {
    const same = s.positions.length === first.positions.length
    const or = (given: Float32Array | null, kept: Float32Array | null) => given ?? (same ? kept : null)
    return {
        positions: s.positions, indices: s.indices ?? first.indices, normals: or(s.normals, first.normals),
        colors: or(s.colors, first.colors), uvs: or(s.uvs, first.uvs), weights: or(s.weights, first.weights), sway: or(s.sway, first.sway),
    }
}

/** The stage's backdrop colour, or transparent while a 3D scene is live behind the panel. */
export function useBackdrop(color: string): string {
    // An external store rather than state plus an effect: a scene is created in its own
    // component's effect, which React runs before the stage's (children first), so a
    // listener added in the stage's effect would miss the first scene entirely.
    const showing = useSyncExternalStore(subscribeBackdrop, () => live !== null)
    return showing ? "rgba(0, 0, 0, 0)" : color
}

function subscribeBackdrop(listener: () => void): () => void {
    backdropListeners.add(listener)
    return () => { backdropListeners.delete(listener) }
}

/**
 * What a physics world uses to move actors: each actor's cached position and
 * rotation updated here, and all of them moved in Unity with one crossing.
 * Keyed by actor, so only actors this module made are batched.
 */
const placed = new WeakMap<Actor, (position: Vec3, rotation: Readonly<Rotation> | null) => void>()

setActorPlacer((list) => {
    const b = bridge()
    const buffer = new Float32Array(list.length * 8)
    let n = 0
    for (const { actor, at, rotation } of list) {
        const set = placed.get(actor)
        if (set === undefined) {
            actor.position = at
            if (rotation !== null) actor.rotation = fromQuat(rotation)
            continue
        }
        const turned = rotation === null ? null : fromQuat(rotation)
        set(vec3(at), turned)
        const q = rotation ?? toQuat(actor.rotation)
        buffer.set([actor.id, at[0], at[1], at[2], q.x, q.y, q.z, q.w], n * 8)
        n++
    }
    if (n === 0) return
    bridgeCall(b, "PlaceMany", () => b.PlaceMany(n * 8 === buffer.length ? buffer : buffer.slice(0, n * 8)), () => {
        // A OneJS from before PlaceMany: one actor at a time, the same result.
        for (let i = 0; i < n * 8; i += 8) {
            b.Move(buffer[i], buffer[i + 1], buffer[i + 2], buffer[i + 3])
            const r = fromQuat({ x: buffer[i + 4]!, y: buffer[i + 5]!, z: buffer[i + 6]!, w: buffer[i + 7]! })
            b.SetRotation(buffer[i], r.yaw, r.pitch, r.roll)
        }
    })
})

/** What an empty PlaceMany or ScaleMany is sent, to ask whether the host has it: both skip it. */
const NO_FLOATS = new Float32Array(0)
/** An id no model has, which a method taking one answers with its refusal and nothing else. */
const NO_MODEL = -1

/** The CS whose ModelBridge was found, so a host is asked once. */
let bridgeIn: unknown

function bridge(): any {
    const cs = globalThis.CS
    // ActorCount came with ModelBridge (OneJS 3.9.5); a host without the type reads it as a path proxy (cs-host.ts).
    if (cs === undefined || bridgeIn !== cs) {
        if (!csHas("OneJS.Models.ModelBridge", () => cs.OneJS?.Models?.ModelBridge?.ActorCount)) {
            throw new Error("[oj] 3D models need glTFast: this host has no OneJS.Models.ModelBridge. In a Unity project, add com.unity.cloud.gltfast with the Package Manager.")
        }
        bridgeIn = cs
    }
    return cs.OneJS.Models.ModelBridge
}

/** A list of numbers as the Float32Array the bridge takes, `width` to an element. */
function floats(list: Numbers | undefined, what: string, width: number): Float32Array | null {
    if (list === undefined || list === null) return null
    const typed = list instanceof Float32Array ? list : Array.isArray(list) ? Float32Array.from(list) : null
    if (typed === null) throw new Error(`[oj] scene.mesh: ${what} is a ${Object.prototype.toString.call(list).slice(8, -1)}; give a Float32Array or an array of numbers`)
    if (typed.length % width !== 0) throw new Error(`[oj] scene.mesh: ${what} has ${typed.length} numbers, which is not ${width} a vertex`)
    return typed
}

/** What a mesh is drawn with besides its colours: one tiled texture, a splat, or neither. Checked before anything is made. */
interface MeshLook {
    texture: { texture: Texture, tiling: [number, number] } | null
    flipbook: { frames: readonly Texture[], seconds: number, tiling: [number, number] } | null
    /** `triplanar` is each layer's metres a repeat, 0 for one read at the uvs. */
    splat: { layers: readonly Texture[], triplanar: readonly number[], tiling: [number, number], heightBlend: number, far: { fadeDistance: number, variation: number } | null, channels: [number, number, number, number], pictureFade: [number, number] } | null
    /** Its pictures, tiling and blend in words, for its light's fingerprint; "" with neither. */
    fingerprint: string
}

function meshLook(o: MeshModelOptions, draw: MeshDrawOptions, b: any): MeshLook {
    const none: MeshLook = { texture: null, flipbook: null, splat: null, fingerprint: "" }
    if (o.texture === undefined && o.splat === undefined) {
        if (o.tiling !== undefined) throw new Error("[oj] scene.mesh: tiling repeats a texture, and this mesh has none. Give texture, or put tiling in the splat.")
        return none
    }
    if (o.texture !== undefined && o.splat !== undefined) throw new Error("[oj] scene.mesh: give texture or splat, not both. A splat's first layer is a texture of its own.")
    const which = o.texture !== undefined ? "texture" : "splat"
    if (o.uvs === undefined) throw new Error(`[oj] scene.mesh ${which}: a ${which} is read at the mesh's uvs, and it has none. Give uvs, two numbers a vertex.`)
    if (draw.depthOnly === true) throw new Error(`[oj] scene.mesh ${which}: a depthOnly mesh draws no colour, so it has nothing to show a ${which} on.`)
    // A picture is the host's object, whose proxy answers `in` from its own fields without asking C#.
    if (o.texture !== null && typeof o.texture === "object" && "frames" in o.texture) {
        const f = o.texture as MeshFrames
        const what = "[oj] scene.mesh texture"
        if (!Array.isArray(f.frames) || f.frames.length < 2 || f.frames.length > 256) throw new Error(`${what}: frames are 2 to 256 pictures, and these are ${Array.isArray(f.frames) ? f.frames.length : typeof f.frames}`)
        f.frames.forEach((frame, i) => picture(frame, `scene.mesh texture frame ${i}`))
        if (typeof f.seconds !== "number" || !(f.seconds > 0) || !Number.isFinite(f.seconds)) throw new Error(`${what}: seconds is ${f.seconds}, how long one time through the frames takes, above 0`)
        if (typeof b.SetMeshFlipbook !== "function") throw new Error(`${what} frames need a newer OneJS: this host's ModelBridge cannot play a flipbook (it came with runtime 1.10).`)
        const tiling = tilingOf(o.tiling, "scene.mesh tiling")
        return { texture: null, flipbook: { frames: f.frames.slice(), seconds: f.seconds, tiling }, splat: null, fingerprint: `frames ${f.frames.map(identityOf).join(" ")} ${f.seconds} ${tiling.join(" ")}` }
    }
    if (o.texture !== undefined) {
        if (typeof b.SetMeshTexture !== "function") throw new Error("[oj] scene.mesh texture needs a newer OneJS: this host's ModelBridge cannot put a texture on a mesh (it came with runtime 1.6).")
        picture(o.texture, "scene.mesh texture")
        const tiling = tilingOf(o.tiling, "scene.mesh tiling")
        return { texture: { texture: o.texture as Texture, tiling }, flipbook: null, splat: null, fingerprint: `texture ${identityOf(o.texture)} ${tiling.join(" ")}` }
    }
    if (typeof b.SetMeshSplat !== "function") throw new Error("[oj] scene.mesh splat needs a newer OneJS: this host's ModelBridge cannot paint a mesh (it came with runtime 1.6).")
    if (o.tiling !== undefined) throw new Error("[oj] scene.mesh: a splat's tiling goes inside it, splat: { layers, weights, tiling }.")
    const s = o.splat!
    if (s === null || typeof s !== "object") throw new Error("[oj] scene.mesh splat is { layers, weights }")
    if (!Array.isArray(s.layers) || s.layers.length < 1 || s.layers.length > 4) {
        throw new Error(`[oj] scene.mesh splat: layers are one to four pictures from loadTexture, and these are ${Array.isArray(s.layers) ? s.layers.length : typeof s.layers}`)
    }
    const layers: Texture[] = [], triplanar: number[] = []
    s.layers.forEach((layer, i) => {
        const what = `scene.mesh splat layer ${i}`
        // A picture is the host's object, whose proxy answers `in` from its own fields without asking C#.
        if (layer !== null && typeof layer === "object" && "picture" in layer) {
            const l = layer as MeshSplatLayer
            picture(l.picture, `${what} picture`)
            if (typeof l.triplanar !== "number" || !(l.triplanar > 0) || !Number.isFinite(l.triplanar)) {
                throw new Error(`[oj] ${what}: triplanar is ${l.triplanar}, the metres one repeat of its picture spans, above 0`)
            }
            layers.push(l.picture)
            triplanar.push(l.triplanar)
            return
        }
        picture(layer, what)
        layers.push(layer as Texture)
        triplanar.push(0)
    })
    if (triplanar.some((m) => m > 0) && typeof b.SetMeshSplatTriplanar !== "function") {
        throw new Error("[oj] scene.mesh splat triplanar needs a newer OneJS: this host's ModelBridge cannot project a layer (it came with runtime 1.6).")
    }
    if (s.weights === undefined) throw new Error(`[oj] scene.mesh splat: weights are required, ${s.layers.length} a vertex (one a layer)`)
    const heightBlend = s.heightBlend ?? 0
    if (typeof heightBlend !== "number" || !(heightBlend >= 0 && heightBlend <= 1)) throw new Error(`[oj] scene.mesh splat: heightBlend is ${heightBlend}, and runs from 0 (the weights alone) to 1`)
    const tiling = tilingOf(s.tiling, "scene.mesh splat tiling")
    const fadeDistance = s.fadeDistance ?? FAR_DEFAULTS.fadeDistance
    if (typeof fadeDistance !== "number" || !(fadeDistance >= 0) || !Number.isFinite(fadeDistance)) {
        throw new Error(`[oj] scene.mesh splat: fadeDistance is ${fadeDistance}, the metres from the camera past which the layers blur, or 0 for none`)
    }
    const variation = s.variation ?? FAR_DEFAULTS.variation
    if (typeof variation !== "number" || !(variation >= 0 && variation <= 1)) throw new Error(`[oj] scene.mesh splat: variation is ${variation}, and runs from 0 (an even shade) to 1`)
    if (s.channels !== undefined && (!Array.isArray(s.channels) || s.channels.length !== layers.length)) {
        throw new Error(`[oj] scene.mesh splat: channels are one a layer, ${layers.length} here, each 0 to 3 or null`)
    }
    const channels = [-1, -1, -1, -1] as [number, number, number, number]
    for (let i = 0; i < layers.length; i++) {
        const c = s.channels === undefined ? i : s.channels[i]
        if (c !== null && c !== 0 && c !== 1 && c !== 2 && c !== 3) throw new Error(`[oj] scene.mesh splat: layer ${i}'s channel is ${c}, a dot's byte from 0 to 3, or null for a layer the picture does not paint`)
        channels[i] = c ?? -1
    }
    if (channels.every((c) => c === -1)) throw new Error("[oj] scene.mesh splat: every channel is null, so a picture would paint nothing")
    const pictureFade = s.pictureFade ?? [0, 0]
    if (s.pictureFade !== undefined && (!Array.isArray(pictureFade) || !(pictureFade[0] >= 0 && pictureFade[1] > pictureFade[0]) || !Number.isFinite(pictureFade[1]))) {
        throw new Error(`[oj] scene.mesh splat: pictureFade is ${JSON.stringify(s.pictureFade)}, and is [from, to] in metres from the camera, the nearer first`)
    }
    // A OneJS from before them draws the ground as it always has, unless the cart asked for them by name.
    const canFar = bridgeHas(b, "SetMeshSplatFar", () => b.SetMeshSplatFar(NO_MODEL, 0, 0))
    if (!canFar && (s.fadeDistance !== undefined || s.variation !== undefined)) {
        throw new Error("[oj] scene.mesh splat fadeDistance and variation need a newer OneJS: this host's ModelBridge cannot fade a splat (it came with runtime 1.8).")
    }
    return {
        texture: null,
        flipbook: null,
        splat: { layers, triplanar, tiling, heightBlend, far: canFar ? { fadeDistance, variation } : null, channels, pictureFade: [pictureFade[0], pictureFade[1]] },
        fingerprint: `splat ${layers.map(identityOf).join(" ")} ${tiling.join(" ")} ${heightBlend}` + (triplanar.some((m) => m > 0) ? ` triplanar ${triplanar.join(" ")}` : ""),
    }
}

/** Seconds the first picture set on a mesh already made takes to show. */
const PICTURE_ARRIVES = 0.3

/** Each splat picture's id in the bridge, and the scene it was made for. Destroyed, it has none. */
const splatPictures = new WeakMap<SplatPicture, { id: number, generation: number }>()

/** `p`'s id, or an error saying why it cannot be shown. */
function splatPictureId(p: unknown, what: string): number {
    const known = p !== null && typeof p === "object" ? splatPictures.get(p as SplatPicture) : undefined
    if (known === undefined) throw new Error(`[oj] ${what} is ${p === null || typeof p !== "object" ? String(p) : "no picture there is"}: give one made by scene.splatPicture and not destroyed`)
    if (known.generation !== generation) throw new Error(`[oj] ${what} was made for a scene that is gone. Make it again with scene.splatPicture once the scene is live.`)
    return known.id
}

/** A picture's dots checked before the bridge copies them: `null` for what was left out. */
function dots(given: Uint8Array | undefined, name: string, size: number, what: string): Uint8Array | null {
    if (given === undefined) return null
    if (!(given instanceof Uint8Array)) throw new Error(`[oj] ${what}: ${name} are a Uint8Array, four bytes a dot`)
    if (given.length !== size * size * 4) throw new Error(`[oj] ${what}: ${name} has ${given.length} bytes, and ${size} by ${size} dots take ${size * size * 4}, four each`)
    return given
}

/** What a splat's `fadeDistance` and `variation` are when a cart leaves them out. */
const FAR_DEFAULTS = { fadeDistance: 60, variation: 0.15 }

const SOFTNESS = ["hard", "low", "medium", "high"] as const
// How scene.mesh's colour meets what is behind it (MeshOptions' `blend`).
const BLENDS: readonly string[] = ["alpha", "add", "premultiplied", "premultipliedTexture"]
const SUN_SHADOW_KEYS = new Set(["distance", "cascades", "softness", "resolution"])

/**
 * The sun's shadows as SetSunShadows takes them, each -1 for the host's own: metres,
 * cascades, softness 0 (hard) to 3 (high), and resolution. Null for no shadows.
 */
function sunShadowsOf(shadows: boolean | SunShadows | undefined, b: any): [number, number, number, number] | null {
    if (shadows === false) return null
    if (shadows === undefined || shadows === true) return [-1, -1, -1, -1]
    if (shadows === null || typeof shadows !== "object" || Array.isArray(shadows)) {
        throw new Error(`[oj] sun shadows is ${JSON.stringify(shadows)}: true, false, or { distance, cascades, softness, resolution }`)
    }
    for (const key of Object.keys(shadows)) {
        if (!SUN_SHADOW_KEYS.has(key)) throw new Error(`[oj] sun shadows has no option "${key}": it takes distance, cascades, softness and resolution`)
    }
    const { distance, cascades, softness, resolution } = shadows
    if (distance !== undefined && !(typeof distance === "number" && distance > 0 && Number.isFinite(distance))) {
        throw new Error(`[oj] sun shadows distance is ${distance}: metres above 0`)
    }
    if (cascades !== undefined && !(cascades === 1 || cascades === 2 || cascades === 3 || cascades === 4)) {
        throw new Error(`[oj] sun shadows cascades is ${cascades}: 1, 2, 3 or 4`)
    }
    const soft = softness === undefined ? -1 : SOFTNESS.indexOf(softness)
    if (softness !== undefined && soft < 0) throw new Error(`[oj] sun shadows softness is ${JSON.stringify(softness)}: "hard", "low", "medium" or "high"`)
    if (resolution !== undefined && !(resolution === 1024 || resolution === 2048 || resolution === 4096)) {
        throw new Error(`[oj] sun shadows resolution is ${resolution}: 1024, 2048 or 4096`)
    }
    const out: [number, number, number, number] = [distance ?? -1, cascades ?? -1, soft, resolution ?? -1]
    if (out.some((v) => v >= 0) && typeof b.SetSunShadows !== "function") throw new Error(NO_SUN_SHADOWS)
    return out
}

const NO_SUN_SHADOWS = "[oj] sun shadows distance, cascades, softness and resolution need a newer OneJS: this host's ModelBridge casts the sun's shadows as it ships them (they came with runtime 1.7)."

function picture(texture: unknown, what: string): void {
    if (texture === null || typeof texture !== "object") throw new Error(`[oj] ${what} is a ${texture === null ? "null" : typeof texture}; give a picture from loadTexture`)
}

function tilingOf(tiling: Tiling | undefined, what: string): [number, number] {
    const t = tiling ?? 1
    const pair: [number, number] = typeof t === "number" ? [t, t] : Array.isArray(t) && t.length === 2 ? [t[0], t[1]] : [NaN, NaN]
    if (!pair.every((n) => typeof n === "number" && n > 0 && Number.isFinite(n))) throw new Error(`[oj] ${what} is ${JSON.stringify(tiling)}; give a number above 0, or [u, v]`)
    return pair
}

function identityOf(texture: Texture): string {
    return textureIdentity(texture) ?? "?"
}

function utf16(text: string): Uint16Array {
    const out = new Uint16Array(text.length)
    for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i)
    return out
}

function indexList(list: MeshData["indices"] | undefined): Uint32Array | Uint16Array | null {
    if (list === undefined || list === null) return null
    if (list instanceof Uint32Array || list instanceof Uint16Array) return list
    if (Array.isArray(list)) return Uint32Array.from(list)
    throw new Error(`[oj] scene.mesh: indices are a ${Object.prototype.toString.call(list).slice(8, -1)}; give a Uint32Array, a Uint16Array or an array of numbers`)
}

function rootElement(): any {
    return getCurrentRuntime()?.root ?? globalThis.__root
}

/** Said once each: a host without AcquireSceneTexture, or without AcquireSceneDepth. */
const saidNoLender = new Set<string>()
/** Said once: a host without SetSky. */
let saidNoSky = false
/** Said once: a host without SetSkyReflect. */
let saidNoSkyReflect = false
let saidNoDrawCounts = false

/** `v` if the bridge can draw it; it throws for anything else, before anything changes. */
function checkReflections(v: unknown): Reflections {
    if (v === "sky" || v === false) return v
    if (v === "world") throw new Error("[oj] scene.reflections \"world\" is not available yet: only \"sky\" is, from runtime 1.8.")
    throw new Error(`[oj] scene.reflections takes "sky" or false, not ${JSON.stringify(v)}.`)
}

type SkyNow = { top: ColorInput, horizon: ColorInput, bottom?: ColorInput, sun: { size: number, glow: number } | false, stars: number }

/** `o` over `was` (or the defaults), every colour parsed so a typo throws before anything changes. */
function nextSky(was: SkyNow | null, o: SkyOptions, d: typeof SCENE_DEFAULTS): SkyNow {
    const base: SkyNow = was ?? { ...d.sky, sun: { ...d.sky.sun } }
    const sun = o.sun === undefined ? base.sun
        : o.sun === false ? false
        : { ...(base.sun || d.sky.sun), ...o.sun }
    const next: SkyNow = { ...base, ...o, sun, stars: o.stars ?? base.stars }
    rgb(next.top, "sky top")
    rgb(next.horizon, "sky horizon")
    if (next.bottom !== undefined) rgb(next.bottom, "sky bottom")
    return next
}

/** Any colour oj takes as the three sRGB floats the bridge takes. `what` names it in the error. */
function rgb(c: ColorInput, what = "colour"): [number, number, number] {
    const [r, g, b] = toRGBA(c, `[oj] scene ${what}`)
    return [r, g, b]
}

/** What a height fog's parts are when left out: the sea's level, and e every 50 m. */
const FOG_HEIGHT = { base: 0, thickness: 50 }

type FogNow = {
    color?: ColorInput
    near: number
    far: number
    mode: "linear" | "exp" | "exp2"
    density?: number
    height: { base: number, thickness: number } | null
}

/** The fog with `o`'s parts in place of `was`'s, refused before anything changes when it cannot be drawn. */
function nextFog(was: FogNow | null, o: FogOptions, d: typeof SCENE_DEFAULTS): FogNow {
    const base: FogNow = was ?? { near: d.fog.near, far: d.fog.far, mode: d.fog.mode, height: null }
    const height = o.height === undefined ? base.height
        : o.height === false ? null
        : { ...(base.height ?? FOG_HEIGHT), ...o.height }
    const next: FogNow = { ...base, ...o, height }
    if (next.color !== undefined) rgb(next.color, "fog color")
    if (next.mode !== "linear" && next.mode !== "exp" && next.mode !== "exp2") throw new Error(`[oj] scene.fog: mode is ${JSON.stringify(next.mode)}: "linear", "exp" or "exp2"`)
    if (next.density !== undefined && (!(next.density >= 0) || !Number.isFinite(next.density))) throw new Error(`[oj] scene.fog: density is ${next.density}: a metre, 0 or more`)
    if (height !== null) {
        if (next.mode === "linear") throw new Error(`[oj] scene.fog: height needs mode "exp" or "exp2": a linear ramp has no density to thin with height`)
        if (!Number.isFinite(height.base)) throw new Error(`[oj] scene.fog: height base is ${height.base}: metres up`)
        if (!(height.thickness > 0) || !Number.isFinite(height.thickness)) throw new Error(`[oj] scene.fog: height thickness is ${height.thickness}: metres for the density to fall by e, above 0`)
    }
    return next
}

/** The fog's density, or the one that makes it 95% whole at `far`: e^-3 left, from `near`. */
function fogDensity(f: FogNow): number {
    if (f.density !== undefined) return f.density
    const span = Math.max(f.far - f.near, 1e-3)
    return (f.mode === "exp2" ? Math.sqrt(3) : 3) / span
}

type WindNow = { direction: readonly [number, number], strength: number, gust: number }

/** The wind with `o`'s parts in place of `was`'s, refused before anything changes when it is no wind. */
function nextWind(was: WindNow, o: WindOptions | undefined): WindNow {
    const next = { ...was, ...o }
    const [x, z] = next.direction ?? [NaN, NaN]
    if (!Number.isFinite(x) || !Number.isFinite(z) || (x === 0 && z === 0)) throw new Error(`[oj] scene.wind: direction is [${next.direction}], and is the way it blows as [x, z], not both 0`)
    if (!(next.strength >= 0) || !Number.isFinite(next.strength)) throw new Error(`[oj] scene.wind: strength is ${next.strength}, and is 0 or more`)
    if (!(next.gust >= 0 && next.gust <= 1)) throw new Error(`[oj] scene.wind: gust is ${next.gust}, and runs from 0 to 1`)
    return { direction: [x, z], strength: next.strength, gust: next.gust }
}

/** A scatter's range as the bridge takes it, or null for none, checked before anything is made. */
function scatterRange(o: ScatterOptions): [from: number, to: number, fade: number] | null {
    const from = o.from ?? 0, to = o.to ?? Infinity, fade = o.fade ?? 0
    if (typeof from !== "number" || !(from >= 0) || !Number.isFinite(from)) throw new Error(`[oj] scene.scatter: from is ${from}, and is 0 or more metres`)
    if (typeof to !== "number" || !(to > from)) throw new Error(`[oj] scene.scatter: to is ${to}, and is further than from (${from})`)
    if (typeof fade !== "number" || !(fade >= 0) || !Number.isFinite(fade)) throw new Error(`[oj] scene.scatter: fade is ${fade}, and is 0 or more metres`)
    return from === 0 && to === Infinity ? null : [from, to, fade]
}

// models

/** A shine as the bridge takes it, mode and strength, checked before anything is made. */
function shineArgs(shine: Shine, what: string): [mode: string, strength: number] {
    if (shine === null || typeof shine !== "object") throw new Error(`[oj] ${what} is ${JSON.stringify(shine)}, and is { mode: "add" | "multiply", strength }`)
    if (shine.mode !== "add" && shine.mode !== "multiply") throw new Error(`[oj] ${what}: mode is ${JSON.stringify(shine.mode)}, and is "add" or "multiply"`)
    const strength = shine.strength ?? 1
    if (typeof strength !== "number" || !(strength >= 0 && strength <= 1)) throw new Error(`[oj] ${what}: strength is ${strength}, and runs from 0 to 1`)
    return [shine.mode, strength]
}

/** A model's load, as `loads` keys it: its file, its mask when it has one, and the model whose clips it plays. */
function loadKey(name: string, o: { colorMask?: string, clips?: Model, shine?: Shine }): string {
    const mask = o.colorMask === undefined ? "" : `\nmask ${assetUrl(o.colorMask)}`
    const clips = o.clips === undefined ? "" : `\nclips ${o.clips.id}`
    const shine = o.shine === undefined ? "" : `\nshine ${o.shine.mode} ${o.shine.strength ?? 1}`
    return `${assetUrl(name)}${mask}${clips}${shine}`
}

/**
 * How many milliseconds of each frame loading models may take, shared by every
 * load in flight, for a loading screen that keeps its frame rate while the
 * models arrive. `0`, the default, keeps the engine's own pace, up to about 17
 * ms a frame on top of the frame's own work. It changes loads already under
 * way, so a game can load behind its loading screen at 4 ms and set it back to
 * 0 after; a lower budget makes the loads take more frames. Each frame takes at
 * least one step of a load, so a step longer than the budget still runs. A new
 * scene starts at 0.
 *
 *     setLoadBudget(4)
 *     await Promise.all([loadModel("villager.glb"), loadModel("cart.glb")])
 *     setLoadBudget(0)
 */
export function setLoadBudget(ms: number): void {
    if (!(ms >= 0) || ms === Infinity) throw new Error(`[oj] setLoadBudget(${ms}): a budget is 0 or more milliseconds`)
    const b = bridge()
    if (typeof b.LoadBudget !== "number") throw new Error("[oj] setLoadBudget needs a newer OneJS: this host's ModelBridge has no load budget.")
    b.LoadBudget = ms
}

/** Says so when `model` was freed by unload, before its handle reaches a bridge that has forgotten it. */
function checkNotFreed(model: Model, what: string): void {
    const name = freedModels.get(model)
    if (name !== undefined) throw new Error(`[oj] ${what}: ${name} was unloaded. Load it again, and use the model that load gives.`)
}

/** Models loaded with a colour mask, which `colors` needs. */
const masked = new WeakSet<Model>()

function modelByHandle(b: any, id: number, born: number): Model {
    const clips = String(b.Clips(id)).split("\n").filter((c) => c !== "")
    const joints = bridgeCall(b, "Joints", () => String(b.Joints(id)).split("\n").filter((j) => j !== ""), () => [])
    const parts = bridgeCall(b, "Parts", () => String(b.Parts(id)).split("\n").filter((p) => p !== ""), () => [])
    let own: Texture | null | undefined
    const model: Model = Object.freeze({
        id, clips: Object.freeze(clips), height: Number(b.Height(id)), joints: Object.freeze(joints), parts: Object.freeze(parts),
        get texture(): Texture | null {
            if (own !== undefined) return own
            if (typeof b.ModelTexture !== "function") throw new Error("[oj] model.texture needs a newer OneJS: this host's ModelBridge cannot hand back a model's picture (it came with runtime 1.11).")
            own = (b.ModelTexture(id) ?? null) as Texture | null
            return own
        },
    })
    generationOf.set(model, born)
    return model
}

export interface ModelPackOptions<Id extends string, TextureId extends string = string> {
    /** SHA-256 of the exact Unity AssetBundle file, as 64 lowercase hexadecimal digits. */
    readonly sha256: string
    /** Prefab addresses in the bundle are models-v1/<id>. */
    readonly ids: readonly Id[]
    /** Optional Texture2D addresses in the bundle, textures-v1/<id>. */
    readonly textureIds?: readonly TextureId[]
}

function validPackIds(ids: readonly string[]): boolean {
    return ids.every(id => /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id))
        && new Set(ids.map(id => id.toLowerCase())).size === ids.length
}

/**
 * Loads a Unity model pack as one unit. Models spawn like file models. When
 * textureIds is given, the loose pictures are under textures, by ID. Nothing is
 * exposed until the digest and every asset are ready. It all lives until the
 * scene goes, or until `unload([name])` once nothing in the scene uses it.
 */
export function loadModelPack<const Id extends string, const TextureId extends string>(
    name: string, options: ModelPackOptions<Id, TextureId> & { readonly textureIds: readonly TextureId[] },
): Promise<Readonly<Record<Id, Model> & { textures: Readonly<Record<TextureId, Texture>> }>>
export function loadModelPack<const Id extends string>(
    name: string, options: ModelPackOptions<Id>,
): Promise<Readonly<Record<Id, Model>>>
export async function loadModelPack(name: string, options: ModelPackOptions<string>): Promise<object> {
    const what = `[oj] loadModelPack("${name}")`
    if (!/^(?:[A-Za-z0-9][A-Za-z0-9._-]*\/)*[A-Za-z0-9][A-Za-z0-9._-]*\.ojbundle$/i.test(name) || name.includes("..")) {
        throw new Error(`${what}: give a cart asset name ending in .ojbundle`)
    }
    if (!/^[0-9a-f]{64}$/.test(options.sha256)) throw new Error(`${what}: give the pack's lowercase SHA-256`)
    const ids = [...options.ids].sort()
    const textureIds = options.textureIds === undefined ? undefined : [...options.textureIds].sort()
    if (!validPackIds(ids) || (textureIds !== undefined && !validPackIds(textureIds))) {
        throw new Error(`${what}: give unique IDs using letters, digits, underscores and hyphens`)
    }
    if (ids.length + (textureIds?.length ?? 0) === 0) throw new Error(`${what}: give at least one model or texture ID`)
    if (textureIds !== undefined && ids.includes("textures")) throw new Error(`${what}: "textures" is reserved when requesting loose pictures`)
    const b = bridge()
    if (b.ModelPackVersion !== 1) throw new Error(`${what} needs a newer OneJS runtime with model pack support`)
    if (textureIds?.length && typeof b.LoadModelPackAssets !== "function") {
        throw new Error(`${what} needs a newer OneJS runtime to load loose pack textures`)
    }
    if (assetShipped(name) === false) throw new Error(`${what}: this build does not ship the pack`)
    const sha = options.sha256
    const mapped = assetInfo(name)
    if (mapped !== undefined && mapped.sha256 !== sha) throw new Error(`${what}: SHA-256 does not match the cart's file map`)

    const directory = ids.join("\n")
    const textures = textureIds?.join("\n")
    const known = packLoads.get(sha)
    if (known !== undefined) {
        if (known.directory !== directory || known.textures !== textures) {
            throw new Error(`${what}: declare the same model and texture IDs each time this pack is loaded`)
        }
        known.names.add(name)
        known.asks++
        return known.assets
    }
    const born = generation
    const read = async (): Promise<object> => {
        const bytes = await loadAssetBytes(name)
        if (await sha256(bytes, b) !== sha) throw new Error(`${what}: SHA-256 does not match the downloaded pack`)
        if (born !== generation) throw new Error(`${what}: the scene went away while the pack was loading`)
        const loaded = textures
            ? await b.LoadModelPackAssets(bytes, directory, textures)
            : await b.LoadModelPack(bytes, directory)
        if (born !== generation) throw new Error(`${what}: the scene went away while the pack was loading`)
        const [handles, textureHandle] = String(loaded).split(";")
        const idsOnHost = handles ? handles.split(",").map(Number) : []
        const lease = Number(textureHandle ?? 0)
        try {
            const models = Object.fromEntries(ids.map((id, i) => {
                const model = modelByHandle(b, idsOnHost[i]!, born)
                packedModelIdentity.set(model, { name: `${name}#${id}`, sha })
                return [id, model]
            }))
            entry.free = () => {
                const use = bridgeCall(b, "UnloadModelPack", () => String(b.UnloadModelPack(idsOnHost[0] ?? lease)), () => "this host's OneJS frees a pack only with its scene")
                if (use === "") for (const [id, model] of Object.entries(models)) freedModels.set(model, `${name}#${id}`)
                return use
            }
            if (textureIds === undefined) return Object.freeze(models)
            const pictures: ArrayLike<Texture> = lease ? b.ModelPackTextures(lease) : []
            const directory = Object.freeze(Object.fromEntries(textureIds.map((id, i) => [id, pictures[i]!])))
            return Object.freeze({ ...models, textures: directory })
        } catch (e) {
            for (const handle of idsOnHost) b.Unload(handle)
            if (lease) b.UnloadModelPackTextures(lease)
            throw e
        }
    }
    const entry: PackLoad = { names: new Set([name]), directory, textures, assets: read(), asks: 1, free: null }
    packLoads.set(sha, entry)
    entry.assets.catch(() => { if (packLoads.get(sha) === entry) packLoads.delete(sha) })
    return entry.assets
}

/** The names of the packs loaded or loading now, for unload to open a folder against. */
export function loadedPackNames(): string[] {
    return [...packLoads.values()].flatMap((entry) => [...entry.names])
}

/**
 * Frees the pack loaded as `name`, its models and its pictures together, so
 * the next loadModelPack loads it afresh. All of it or nothing: a pack with a
 * use left in the scene stays whole, and says what the use is. One still
 * loading is waited for, and stays when it was asked for again meanwhile.
 * True when nothing by that name is held any more.
 */
export async function forgetModelPack(name: string): Promise<boolean> {
    const named = [...packLoads].filter(([, entry]) => entry.names.has(name))
    const gone = await Promise.all(named.map(async ([sha, entry]) => {
        const asks = entry.asks
        await entry.assets.catch(() => null)
        // Its load failed, its scene went, or another unload freed it.
        if (packLoads.get(sha) !== entry) return !loadedPackNames().includes(name)
        const use = entry.asks !== asks ? "it was asked for again" : entry.free!()
        if (use === "") return packLoads.delete(sha)
        console.warn(`[oj] ${name} stays loaded: ${use}.`)
        return false
    }))
    return gone.every((g) => g)
}

/**
 * Loads one of this game's .glb files by name, or any URL. A file asked for again
 * while its scene lives shares the first load, so ten components each calling
 * `useModel("ghost.glb")` load it once.
 *
 * `colorMask` names a picture laid out as the model's own, which says where an
 * actor's `colors` go: its red, green, blue and alpha are how much of colours
 * 1 to 4 a texel takes, and where all four are 0 the model's picture shows as
 * it is. A picture with no alpha channel is all of colour 4. The same file
 * with another mask, or none, is another model.
 *
 * `clips` is a loaded model whose clips this one plays as if they were in its
 * own file, so many bodies on one skeleton hold their clips once. Every joint
 * of the giver must be in this file under the same name and parents, and the
 * load rejects naming the first that is not. The giver stays loaded while a
 * model plays its clips.
 *
 *     const moves = await loadModel("villager-moves.glb")
 *     const tom = await loadModel("villager.glb", { clips: moves })
 *     tom.clips                    // the moves' clips
 */
export function loadModel(name: string, options: { colorMask?: string, clips?: Model, shine?: Shine } = {}): Promise<Model> {
    const url = assetUrl(name)
    const key = loadKey(name, options)
    let loading = loads.get(key)
    if (loading === undefined) {
        const b = bridge()
        const born = generation
        const { colorMask, clips: giver, shine } = options
        if (shine !== undefined) {
            try {
                shineArgs(shine, `loadModel("${name}") shine`)
            } catch (e) {
                return Promise.reject(e)
            }
            if (typeof b.SetModelShine !== "function") return Promise.reject(new Error("[oj] loadModel shine needs a newer OneJS: this host's ModelBridge has no shine (it comes with runtime 1.11)."))
        }
        if (colorMask !== undefined && typeof b.SetColorMask !== "function") {
            return Promise.reject(new Error("[oj] loadModel colorMask needs a newer OneJS: this host's ModelBridge cannot colour an actor (it came with runtime 1.9)."))
        }
        if (giver !== undefined && typeof b.TakeClips !== "function") {
            return Promise.reject(new Error("[oj] loadModel clips needs a newer OneJS: this host's ModelBridge cannot give a model another's clips (it came with runtime 1.9)."))
        }
        if (giver !== undefined && generationOf.get(giver) !== generation) {
            return Promise.reject(new Error(`[oj] loadModel("${name}") clips: that model was loaded for a scene that is gone. Load it again first.`))
        }
        if (giver !== undefined) {
            try {
                checkNotFreed(giver, `loadModel("${name}") clips`)
            } catch (e) {
                return Promise.reject(e)
            }
        }
        loading = (async () => {
            // Together, so a mask costs a load no round trip of its own.
            const [id, picture] = await Promise.all([b.Load(url) as Promise<number>, colorMask === undefined ? null : loadTexture(colorMask)])
            if (picture !== null) {
                const problem = generation === born ? String(b.SetColorMask(id, picture) ?? "") : ""
                if (problem !== "") {
                    b.Unload?.(id)
                    throw new Error(`[oj] loadModel("${name}") colorMask: ${problem}`)
                }
            }
            if (shine !== undefined && generation === born) {
                const problem = String(b.SetModelShine(id, ...shineArgs(shine, "")) ?? "")
                if (problem !== "") {
                    b.Unload?.(id)
                    throw new Error(`[oj] loadModel("${name}") shine: ${problem}`)
                }
            }
            if (giver !== undefined && generation === born) {
                const problem = String(b.TakeClips(id, giver.id) ?? "")
                if (problem !== "") {
                    b.Unload?.(id)
                    throw new Error(`[oj] loadModel("${name}") clips: ${problem}`)
                }
            }
            const model = modelByHandle(b, id, born)
            modelUrls.set(model, url)
            modelNames.set(model, name)
            if (picture !== null) masked.add(model)
            return model
        })()
        loads.set(key, loading)
        // Forgotten on failure, so a file added after the first ask still loads.
        const settled = loading
        settled.catch(() => { if (loads.get(key) === settled) loads.delete(key) })
    }
    return loading
}

/**
 * Lets go of a model loadModel holds, so its meshes and textures come back:
 * the next ask loads it again. One with a copy still in the world is kept,
 * since the copies share it, and says so: remove its last actor first. A
 * host whose bridge cannot free one model keeps it until the scene goes, as
 * every model did before. True when it is not held any more.
 */
export async function forgetModel(name: string, options: { colorMask?: string, clips?: Model, shine?: Shine } = {}): Promise<boolean> {
    const key = loadKey(name, options)
    const loading = loads.get(key)
    if (loading === undefined) return true
    const model = await loading.catch(() => null)
    if (loads.get(key) !== loading) return !loads.has(key)
    if (model === null || generationOf.get(model) !== generation) {
        // Failed, or its scene already went and took it along.
        loads.delete(key)
        return true
    }
    const b = bridge()
    // A OneJS from before Unload keeps every model it loaded.
    const unloaded = bridgeCall(b, "Unload", () => b.Unload(model.id) === true, () => null)
    if (unloaded === true) {
        loads.delete(key)
        freedModels.set(model, name)
        return true
    }
    if (unloaded === false) console.warn(`[oj] ${name} is still in the scene, or another model plays its clips, so it stays loaded. Unload it after its last copy and those models are gone.`)
    return false
}

/**
 * A resource owned by the current mount. The external store is recreated on
 * a preview swap, so its native value never enters the hook state snapshot.
 */
function useSceneResource<T>(): [T | null, (value: T) => void] {
    const store = useMemo(() => {
        let value: T | null = null
        const listeners = new Set<() => void>()
        return {
            read: () => value,
            subscribe(listener: () => void) {
                listeners.add(listener)
                return () => { listeners.delete(listener) }
            },
            set(next: T) {
                if (Object.is(value, next)) return
                value = next
                for (const listener of listeners) listener()
            },
        }
    }, [])
    return [useSyncExternalStore(store.subscribe, store.read), store.set]
}

/**
 * The hook form: null until the file has loaded. `options` as `loadModel`'s,
 * and `clips` may be the null another `useModel` gives while its file loads,
 * which this one waits for:
 *
 *     const moves = useModel("villager-moves.glb")
 *     const tom = useModel("villager.glb", { clips: moves })
 */
export function useModel(name: string, options: { colorMask?: string, clips?: Model | null, shine?: Shine } = {}): Model | null {
    const [model, setModel] = useSceneResource<Model>()
    const { colorMask, clips } = options
    // By value, since a shine written inline is a new object every render.
    const shineMode = options.shine?.mode, shineStrength = options.shine?.strength
    useEffect(() => {
        if (clips === null) return
        const shine = shineMode === undefined ? undefined : { mode: shineMode, strength: shineStrength }
        return watchModel(name, setModel, { colorMask, clips, shine })
    }, [name, colorMask, clips, shineMode, shineStrength])
    return model
}

/**
 * useModel's effect: loads the file and hands it over unless stopped first. A
 * stopped load stays quiet when it fails, since pressing Play or a hot reload
 * disposes the scene mid-load and the bridge then cancels it.
 */
export function watchModel(name: string, loaded: (model: Model) => void, options: { colorMask?: string, clips?: Model, shine?: Shine } = {}): () => void {
    let watching = true
    loadModel(name, options).then(
        (model) => { if (watching) loaded(model) },
        (error) => { if (watching) console.error(`[oj] could not load ${name}:`, error) },
    )
    return () => { watching = false }
}

// the scene

/**
 * Sets up the camera and lights, and owns everything spawned through it. Null on
 * the first render, a Scene from then on. Unmounting destroys every actor, light
 * and model, which is also what a hot reload does.
 *
 * Call it once, near the top of the cart, and pass the scene down: a second
 * live scene is an error.
 */
export function useScene(options: SceneOptions = {}): Scene | null {
    const [scene, setScene] = useSceneResource<Scene>()
    useEffect(() => {
        const created = createScene(options)
        setScene(created.scene)
        return created.dispose
        // Read once, on mount, like useWorld: a re-render must not rebuild the world.
        // The scene's methods change it later.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])
    return scene
}

/** The scene without React: what useScene makes on mount and disposes on unmount. */
export function createScene(options: SceneOptions = {}): { scene: Scene, dispose: () => void } {
    const runtime = getCurrentRuntime()
    if (live !== null) {
        // A scene a previous cart left live (its teardown threw before reaching it) is
        // stale, not a second scene: clear it rather than refuse every later cart.
        if (live.runtime !== runtime) live.dispose()
        else throw new Error("[oj] a cart has one 3D scene at a time, and one is already live. Call useScene once, near the top of the cart, and pass the scene to whatever spawns into it.")
    }

    const b = bridge()
    const d = SCENE_DEFAULTS
    const actors: Actor[] = []
    // How fast each actor plays, and whether the scene holds them all.
    const speeds = new Map<number, number>()
    let paused = false
    let rate = 1
    const rateOf = (id: number) => paused ? 0 : rate * (speeds.get(id) ?? 1)
    // A fade reports each value it reaches through `at`, so an interrupted one turns back
    // from where the actor is rather than from where it was going.
    const fades = new Map<number, { from: number, to: number, t: number, seconds: number, at: (v: number) => void, done: () => void }>()
    // What scene.bake bakes into: actors spawned static, every live scatter, and not what is
    // drawn as depth alone or added to what is behind it, which neither blocks light nor takes it.
    const statics = new Set<number>()
    const scatters = new Map<number, { model: Model, data: Float32Array, stride: 5 | 10 }>()
    const unbaked = new WeakSet<Model>()

    // Every colour is parsed before anything is built, so a typo fails without a half-made scene.
    let backgroundColor = options.background ?? d.background
    let sunNow = options.sun === false ? null : { ...d.sun, ...options.sun }
    let ambientNow = { ...d.ambient, ...options.ambient }
    let fogNow = options.fog === undefined || options.fog === false ? null : nextFog(null, options.fog, d)
    let skyNow = options.sky === undefined || options.sky === false ? null : nextSky(null, options.sky, d)
    let reflectionsNow = options.reflections === undefined ? d.reflections : checkReflections(options.reflections)
    let windNow = nextWind(d.wind, options.wind)
    // The wind's clock runs once the scene has a mesh that sways, and holds while it is paused.
    let swaying = false
    let windClock = 0
    rgb(backgroundColor, "background")
    if (sunNow !== null) {
        rgb(sunNow.color, "sun color")
        sunShadowsOf(sunNow.shadows, b)
    }
    rgb(ambientNow.sky, "ambient sky")
    rgb(ambientNow.ground, "ambient ground")

    let cam = { position: vec3(d.camera.position), lookAt: vec3(d.camera.lookAt), fov: d.camera.fov as number, roll: 0 }
    const camera = (c: CameraOptions) => {
        const roll = c.roll ?? cam.roll
        if (typeof roll !== "number" || !Number.isFinite(roll)) throw new Error(`[oj] scene.camera: roll is ${roll}, and is degrees`)
        cam = {
            position: c.position ? vec3(c.position) : cam.position,
            lookAt: c.lookAt ? vec3(c.lookAt) : cam.lookAt,
            fov: c.fov ?? cam.fov,
            roll,
        }
        // SetCamera while unrolled, as every OneJS before roll takes it.
        if (roll === 0) b.SetCamera(...cam.position, ...cam.lookAt, cam.fov)
        else if (typeof b.SetCameraRolled !== "function") throw new Error("[oj] scene.camera roll needs a newer OneJS: this host's ModelBridge cannot roll the camera (it came with runtime 1.10).")
        else b.SetCameraRolled(...cam.position, ...cam.lookAt, cam.fov, roll)
    }
    const applySun = () => {
        if (sunNow === null) {
            b.SetSun(false, 0, -1, 0, 1, 1, 1, 0, false)
            return
        }
        const shadows = sunShadowsOf(sunNow.shadows, b)
        b.SetSun(true, ...sunNow.direction, ...rgb(sunNow.color), sunNow.intensity, shadows !== null)
        if (shadows === null) return
        // A host before runtime 1.7 casts them as it ships them, which is what -1 asks for, so only a cart that asked for more is told.
        const problem = bridgeCall(b, "SetSunShadows", () => String(b.SetSunShadows(...shadows) ?? ""), () => {
            if (shadows.some((v) => v >= 0)) throw new Error(NO_SUN_SHADOWS)
            return ""
        })
        if (problem !== "") throw new Error(`[oj] sun shadows: ${problem}`)
    }
    const applyAmbient = () => b.SetAmbient(...rgb(ambientNow.sky), ...rgb(ambientNow.ground), ambientNow.intensity)
    // Sent only once a cart names it, so a scene that never does draws the host's, on any host.
    const occlusionArgs = (o: boolean | AmbientOcclusion): [boolean, number, number] => {
        const what = "[oj] ambient occlusion"
        if (typeof o === "boolean") return [o, -1, -1]
        if (o === null || typeof o !== "object") throw new Error(`${what} is ${o}, and is true, false or { intensity, radius }`)
        const { intensity, radius } = o
        if (intensity !== undefined && (typeof intensity !== "number" || !(intensity >= 0 && intensity <= 4))) throw new Error(`${what}: intensity is ${intensity}, and runs from 0 to 4`)
        if (radius !== undefined && (typeof radius !== "number" || !(radius > 0) || radius === Infinity)) throw new Error(`${what}: radius is ${radius}, and is metres above 0`)
        return [true, intensity ?? -1, radius ?? -1]
    }
    const applyOcclusion = (o: boolean | AmbientOcclusion) => {
        const args = occlusionArgs(o)
        if (typeof b.SetAmbientOcclusion !== "function") throw new Error("[oj] ambient occlusion needs a newer OneJS: this host's ModelBridge draws the occlusion it is set to (it came with runtime 1.10).")
        const problem = String(b.SetAmbientOcclusion(...args) ?? "")
        if (problem !== "") throw new Error(`[oj] ambient occlusion: ${problem}`)
    }
    if (options.ambient?.occlusion !== undefined) occlusionArgs(options.ambient.occlusion)
    // An older host draws linear fog alone: only a cart that asked for more is told, once.
    let saidNoFogLaw = false
    const applyFog = () => {
        if (fogNow === null) {
            b.SetFog(false, 0, 0, 0, 0, 0)
            return
        }
        b.SetFog(true, ...rgb(fogNow.color ?? skyNow?.horizon ?? backgroundColor), fogNow.near, fogNow.far)
        const fog = fogNow, h = fog.height
        const problem = bridgeCall(b, "SetFogLaw", () => String(b.SetFogLaw(fog.mode, fogDensity(fog), h?.base ?? 0, h?.thickness ?? 0) ?? ""), () => {
            if ((fog.mode !== "linear" || h !== null) && !saidNoFogLaw) {
                saidNoFogLaw = true
                console.warn("[oj] scene.fog mode and height need a newer OneJS: this host's ModelBridge draws linear fog alone (they came with runtime 1.8), so the fog ramps from near to far.")
            }
            return ""
        })
        if (problem !== "") throw new Error(`[oj] scene.fog: ${problem}`)
    }
    // An older host has no wind, and nothing that sways in it: only a cart that asked is told.
    const applyWind = (asked: boolean) => {
        // nextWind refused all the bridge would, so what it answers is "".
        bridgeCall(b, "SetWind", () => b.SetWind(windNow.direction[0], windNow.direction[1], windNow.strength, windNow.gust), () => {
            if (asked) console.warn("[oj] scene.wind needs a newer OneJS: this host's ModelBridge has no wind (it came with runtime 1.7), so nothing sways.")
        })
    }
    // Nothing is sent for a scene that never has a sky, so an older host hears nothing of it.
    let skySent = false
    // The waterline as last set, which a call naming only `y` keeps the rest of; null for none.
    let waterlineNow: Waterline | null = null
    let reflectSent = false
    const applySky = () => {
        if (skyNow === null && !skySent) return
        const sky = skyNow
        // Every colour parsed first, so a typo throws before the host is asked.
        const args = sky === null ? [false, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
            : [true, ...rgb(sky.top), ...rgb(sky.horizon), ...rgb(sky.bottom ?? sky.horizon), sky.sun ? sky.sun.size : 0, sky.sun ? sky.sun.glow : 0, sky.stars]
        const sent = bridgeCall(b, "SetSky", () => { b.SetSky(...args); return true }, () => {
            if (!saidNoSky) console.warn("[oj] scene.sky needs a newer OneJS: this host's ModelBridge has no sky (it came after 3.9.18), so the scene keeps its background colour.")
            saidNoSky = true
            return false
        })
        if (!sent) return
        skySent = true
        // The bridge stops reflecting with the sky, so nothing is owed after a sky(false).
        if (sky === null) { reflectSent = false; return }
        applyReflections()
    }
    // Nothing is sent for a scene never asked to reflect, so its calls are a 1.7 scene's, and
    // nothing while it has no sky: the bridge reflects only the sky it draws.
    const applyReflections = () => {
        if (skyNow === null || !skySent) return
        const on = reflectionsNow === "sky"
        if (!on && !reflectSent) return
        bridgeCall(b, "SetSkyReflect", () => { b.SetSkyReflect(on); reflectSent = on }, () => {
            if (!saidNoSkyReflect) console.warn("[oj] scene.reflections needs a newer OneJS: this host's ModelBridge has no sky reflections (they came with runtime 1.8), so shiny surfaces keep their flat look.")
            saidNoSkyReflect = true
        })
    }

    let shineNow: ShinePictures | null = null
    const applyShine = (next: ShinePictures | null) => {
        if (next !== null && (typeof next !== "object" || Array.isArray(next))) throw new Error(`[oj] scene.shine is ${JSON.stringify(next)}, and is { add, multiply } or null`)
        const add = next?.add ?? null, multiply = next?.multiply ?? null
        if (add !== null) picture(add, "scene.shine add")
        if (multiply !== null) picture(multiply, "scene.shine multiply")
        if (typeof b.SetShinePictures !== "function") {
            if (add !== null || multiply !== null) throw new Error("[oj] scene.shine needs a newer OneJS: this host's ModelBridge has no shine (it comes with runtime 1.11).")
        } else {
            b.SetShinePictures(add, multiply)
        }
        shineNow = next === null ? null : Object.freeze({ add, multiply })
    }

    b.BeginScene()
    camera(options.camera ?? {})
    applySun()
    applyAmbient()
    if (options.ambient?.occlusion !== undefined) applyOcclusion(options.ambient.occlusion)
    b.SetBackground(...rgb(backgroundColor))
    applyFog()
    applySky()
    applyWind(options.wind !== undefined)
    if (options.shine !== undefined && options.shine !== null) applyShine(options.shine)

    // Where an actor is, is kept here: a move made during a frame waits and every one of
    // them crosses to Unity together when the frame ends, or sooner when something is about
    // to read a place back from Unity (screenPoint, pick, bake). A thousand actors moved
    // one crossing each cost several ms a frame. Outside a frame nothing later is promised
    // to send them, so a move crosses as it is made; so does every move on a host with no
    // frame clock or a OneJS from before PlaceMany, and a scale before ScaleMany.
    // Asked with an empty array, which both skip: a missing one reads as "function" on every released OneJS.
    const batchMoves = runtime !== null && bridgeHas(b, "PlaceMany", () => b.PlaceMany(NO_FLOATS))
    const batchScales = runtime !== null && bridgeHas(b, "ScaleMany", () => b.ScaleMany(NO_FLOATS))
    // Which actor carries which on a joint (actor.attachTo).
    const carriedBy = new Map<Actor, Actor>()
    const moved = new Set<(into: Float32Array, at: number) => void>()
    const resized = new Map<number, number>()
    let moveBuffer = new Float32Array(0), scaleBuffer = new Float32Array(0)
    const sendMoves = () => {
        if (moved.size > 0) {
            // The same array while the same number move, which a walking crowd does.
            if (moveBuffer.length !== moved.size * 8) moveBuffer = new Float32Array(moved.size * 8)
            let at = 0
            for (const write of moved) { write(moveBuffer, at); at += 8 }
            moved.clear()
            b.PlaceMany(moveBuffer)
        }
        if (resized.size > 0) {
            if (scaleBuffer.length !== resized.size * 2) scaleBuffer = new Float32Array(resized.size * 2)
            let at = 0
            for (const [id, s] of resized) { scaleBuffer[at] = id; scaleBuffer[at + 1] = s; at += 2 }
            resized.clear()
            b.ScaleMany(scaleBuffer)
        }
    }
    const stopFrameEnd = runtime?.onFrameEnd(sendMoves)
    const canNearFade = () => bridgeHas(b, "SetMeshNearFade", () => b.SetMeshNearFade(NO_MODEL, 0, 0))
    const canTurnJoints = () => bridgeHas(b, "TurnJoints", () => b.TurnJoints(NO_FLOATS))

    // Animation updates itself in play mode; the edit-mode preview has to step it.
    const preview = globalThis.__isPlaying === false
    const stopFrame = runtime?.onFrame((dt: number) => {
        if (preview && actors.length > 0) b.Step(dt)
        if (swaying) {
            if (!paused) windClock += dt * rate
            b.SetWindClock(windClock)
        }
        for (const [id, f] of fades) {
            f.t = Math.min(f.seconds, f.t + dt * rateOf(id))
            const k = f.seconds > 0 ? f.t / f.seconds : 1
            const value = f.from + (f.to - f.from) * k
            b.SetDissolve(id, value)
            f.at(value)
            if (k >= 1) { fades.delete(id); f.done() }
        }
    })

    const spawn = (model: Model, o: SpawnOptions = {}): Actor => {
        if (generationOf.get(model) !== generation) {
            throw new Error("[oj] this model was loaded for a scene that is gone. Load it again with useModel once the scene is live, or keep useModel in the component that lives as long as the scene.")
        }
        checkNotFreed(model, "scene.spawn")
        let position = vec3(o.position ?? [0, 0, 0])
        let rotation: Readonly<Rotation> = Object.freeze({ yaw: o.rotation?.yaw ?? o.yaw ?? 0, pitch: o.rotation?.pitch ?? 0, roll: o.rotation?.roll ?? 0 })
        let scale = o.scale ?? 1
        let cast = o.castShadows ?? true
        let receive = o.receiveShadows ?? true
        let dissolved = 0
        const id: number = b.Spawn(model.id, ...position, rotation.yaw, scale, cast, receive)
        if (o.static === true) statics.add(id)
        if (rotation.pitch !== 0 || rotation.roll !== 0) b.SetRotation(id, rotation.yaw, rotation.pitch, rotation.roll)
        speeds.set(id, o.speed ?? 1)
        if (rateOf(id) !== 1) b.SetSpeed(id, rateOf(id))
        // The rotation as Unity takes it in a batch, made when a batch first needs it.
        let quat: ReturnType<typeof toQuat> | null = null
        const write = (into: Float32Array, at: number) => {
            quat ??= toQuat(rotation)
            into[at] = id
            into[at + 1] = position[0]; into[at + 2] = position[1]; into[at + 3] = position[2]
            into[at + 4] = quat.x; into[at + 5] = quat.y; into[at + 6] = quat.z; into[at + 7] = quat.w
        }
        /** Keeps this actor's place for the frame's one crossing; false where the caller sends it now. */
        const keep = () => {
            if (!batchMoves || !runtime.inFrame) return false
            moved.add(write)
            return true
        }
        let tint: ColorInput = "#ffffff"
        let colors: readonly ColorInput[] = Object.freeze([])
        const needColors = (what: string) => {
            if (typeof b.SetTint !== "function") throw new Error(`[oj] an actor's ${what} needs a newer OneJS: this host's ModelBridge cannot colour an actor (it came with runtime 1.9).`)
        }
        let light: ActorLight | null = null
        const setLight = (next: ActorLight | null) => {
            if (typeof b.SetActorLight !== "function") throw new Error("[oj] actor.light needs a newer OneJS: this host's ModelBridge cannot light an actor of its own (it came with runtime 1.10).")
            if (next === null) {
                b.ClearActorLight(id)
                light = null
                return
            }
            if (typeof next !== "object") throw new Error(`[oj] actor.light is ${JSON.stringify(next)}, and is { ambient, color, direction } or null`)
            const ambient = rgb(next.ambient, "actor light ambient")
            const color = rgb(next.color, "actor light color")
            const intensity = next.intensity ?? 1
            if (typeof intensity !== "number" || !(intensity >= 0) || intensity === Infinity) throw new Error(`[oj] actor.light: intensity is ${intensity}, and is 0 or more`)
            const d = next.direction
            if (!Array.isArray(d) || d.length !== 3 || !d.every((v) => Number.isFinite(v)) || d.every((v) => v === 0)) throw new Error(`[oj] actor.light: direction is ${JSON.stringify(d)}, and is the way it shines as [x, y, z], not all 0`)
            const problem = String(b.SetActorLight(id, ...ambient, ...color, intensity, d[0], d[1], d[2]) ?? "")
            if (problem !== "") throw new Error(`[oj] actor.light: ${problem}`)
            light = Object.freeze({ ...next, direction: Object.freeze([d[0], d[1], d[2]]) as unknown as Vec3 })
        }
        let flash: ColorInput = "#000000"
        const setFlash = (next: ColorInput) => {
            const sent = rgb(next, "actor flash")
            if (typeof b.SetFlash !== "function") throw new Error("[oj] actor.flash needs a newer OneJS: this host's ModelBridge cannot add a colour to an actor (it came with runtime 1.10).")
            const problem = String(b.SetFlash(id, ...sent) ?? "")
            if (problem !== "") throw new Error(`[oj] actor.flash: ${problem}`)
            flash = next
        }
        let shine = 1
        const setShine = (next: number) => {
            if (typeof next !== "number" || !(next >= 0 && next <= 1)) throw new Error(`[oj] actor.shine is ${next}, and runs from 0 to 1`)
            if (typeof b.SetActorShine !== "function") throw new Error("[oj] actor.shine needs a newer OneJS: this host's ModelBridge has no shine (it comes with runtime 1.11).")
            const problem = String(b.SetActorShine(id, next) ?? "")
            if (problem !== "") throw new Error(`[oj] actor.shine: ${problem}`)
            shine = next
        }
        const setTint = (next: ColorInput) => {
            const sent = rgb(next, "actor tint")
            needColors("tint")
            const problem = String(b.SetTint(id, ...sent) ?? "")
            if (problem !== "") throw new Error(`[oj] actor.tint: ${problem}`)
            tint = next
        }
        const setColors = (next: readonly ColorInput[]) => {
            if (!Array.isArray(next) || next.length > 4) throw new Error(`[oj] actor.colors is a list of up to four colours, and this is ${Array.isArray(next) ? `${next.length}` : typeof next}`)
            const sent = new Float32Array(next.length * 3)
            next.forEach((c, i) => sent.set(rgb(c, `actor colors[${i}]`), i * 3))
            if (next.length > 0 && !masked.has(model) && !packedModelIdentity.has(model)) throw new Error("[oj] actor.colors: this model was loaded without a colorMask, which says where each colour goes. Load it with loadModel(file, { colorMask }).")
            needColors("colors")
            const problem = String(b.SetColors(id, sent) ?? "")
            if (problem !== "") throw new Error(`[oj] actor.colors: ${problem}`)
            colors = Object.freeze([...next])
        }
        let texture: Texture | null = null
        const setTexture = (next: Texture | null) => {
            if (next !== null) picture(next, "actor.texture")
            if (typeof b.SetTexture !== "function") throw new Error("[oj] actor.texture needs a newer OneJS: this host's ModelBridge cannot draw a texture on an actor (it came with runtime 1.9).")
            const problem = String(b.SetTexture(id, next) ?? "")
            if (problem !== "") throw new Error(`[oj] actor.texture: ${problem}`)
            texture = next
        }
        const showPart = (verb: string, part: string, on: boolean) => {
            if (typeof part !== "string" || !model.parts.includes(part)) {
                throw new Error(`[oj] actor.${verb}: ${typeof part === "string" ? `${part} is not one of this model's parts` : "it takes the name of a part"}: ${model.parts.join(", ")}`)
            }
            if (typeof b.ShowPart !== "function") throw new Error(`[oj] actor.${verb} needs a newer OneJS: this host's ModelBridge cannot hide a part (it came with runtime 1.9).`)
            b.ShowPart(id, part, on)
        }
        const turn = (next: Partial<Rotation>) => {
            rotation = Object.freeze({ yaw: next.yaw ?? 0, pitch: next.pitch ?? 0, roll: next.roll ?? 0 })
            quat = null
            if (!keep()) b.SetRotation(id, rotation.yaw, rotation.pitch, rotation.roll)
        }
        const actor: Actor = {
            id, model,
            get position() { return position },
            set position(p: Vec3) { position = vec3(p); if (!keep()) b.Move(id, position[0], position[1], position[2]) },
            get rotation(): Readonly<Rotation> { return rotation },
            set rotation(r: Partial<Rotation>) { turn(r) },
            get yaw() { return rotation.yaw },
            set yaw(y: number) { turn({ ...rotation, yaw: y }) },
            get scale() { return scale },
            set scale(s: number) {
                scale = s
                if (batchScales && runtime.inFrame) resized.set(id, s)
                else b.SetScale(id, s)
            },
            get speed() { return speeds.get(id) ?? 1 },
            set speed(s: number) { speeds.set(id, s); b.SetSpeed(id, rateOf(id)) },
            get castShadows() { return cast },
            set castShadows(on: boolean) { cast = on; b.SetShadows(id, cast, receive) },
            get receiveShadows() { return receive },
            set receiveShadows(on: boolean) { receive = on; b.SetShadows(id, cast, receive) },
            attachTo(to, joint, at = {}) {
                if (typeof b.Attach !== "function") throw new Error("[oj] actor.attachTo needs a newer OneJS: this host's ModelBridge cannot attach an actor (it came with runtime 1.9).")
                if (!actors.includes(to)) throw new Error("[oj] actor.attachTo: the actor to attach it to is not in this scene, or was destroyed")
                if (!to.model.joints.includes(joint)) throw new Error(`[oj] actor.attachTo: ${joint} is not one of that model's joints: ${to.model.joints.join(", ")}`)
                const p = vec3(at.position ?? [0, 0, 0])
                const r = Object.freeze({ yaw: at.rotation?.yaw ?? 0, pitch: at.rotation?.pitch ?? 0, roll: at.rotation?.roll ?? 0 })
                const s = at.scale ?? scale
                // What this frame moved crosses first, so a move kept from before does not land on the joint.
                sendMoves()
                const problem = String(b.Attach(id, to.id, joint, p[0], p[1], p[2], r.yaw, r.pitch, r.roll, s) ?? "")
                if (problem !== "") throw new Error(`[oj] actor.attachTo: ${problem}`)
                position = p
                rotation = r
                quat = null
                scale = s
                carriedBy.set(actor, to)
            },
            detach() {
                if (!carriedBy.has(actor)) return
                sendMoves()
                const where = b.Detach(id)
                carriedBy.delete(actor)
                if (where === null || where === undefined) return
                position = vec3([where[0], where[1], where[2]])
                rotation = fromQuat({ x: where[3], y: where[4], z: where[5], w: where[6] })
                quat = null
                scale = where[7]
            },
            hide(part) { showPart("hide", part, false) },
            show(part) { showPart("show", part, true) },
            get tint() { return tint },
            set tint(c: ColorInput) { setTint(c) },
            get flash() { return flash },
            set flash(c: ColorInput) { setFlash(c) },
            get shine() { return shine },
            set shine(v: number) { setShine(v) },
            get light() { return light },
            set light(l: ActorLight | null) { setLight(l) },
            get texture() { return texture },
            set texture(t: Texture | null) { setTexture(t) },
            setTexture(next, options) {
                const material = options?.material
                if (typeof material !== "string" || material.length === 0) {
                    throw new Error("[oj] actor.setTexture: give the original name of a material")
                }
                if (next !== null) picture(next, "actor.setTexture picture")
                if (typeof b.SetMaterialTexture !== "function") {
                    throw new Error("[oj] actor.setTexture needs a newer OneJS runtime to replace a named material's picture")
                }
                const problem = String(b.SetMaterialTexture(id, next, material) ?? "")
                if (problem !== "") throw new Error(`[oj] actor.setTexture: ${problem}`)
            },
            get colors() { return colors },
            set colors(list: readonly ColorInput[]) { setColors(list) },
            play(clip, po = {}) {
                if (!b.Play(id, clip, po.loop ?? true, po.fade ?? 0.15)) {
                    console.warn(`[oj] ${clip} is not one of this model's clips: ${model.clips.join(", ")}`)
                }
            },
            dissolve({ to = 1, seconds = 0.8 }: DissolveOptions = {}) {
                return new Promise<void>((done) => {
                    fades.get(id)?.done()
                    fades.set(id, { from: dissolved, to, t: 0, seconds, at: (v) => { dissolved = v }, done })
                })
            },
            screenPoint(lift = model.height * scale) {
                sendMoves()
                const p = b.PanelPoint(rootElement(), id, lift)
                const x = p.x ?? p[0], y = p.y ?? p[1]
                return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null
            },
            destroy() {
                // What it carries goes with it, as its own destroy would have it go.
                for (const [carried, by] of [...carriedBy]) if (by === actor) carried.destroy()
                carriedBy.delete(actor)
                fades.get(id)?.done()
                fades.delete(id)
                speeds.delete(id)
                statics.delete(id)
                moved.delete(write)
                resized.delete(id)
                const i = actors.indexOf(actor)
                if (i >= 0) actors.splice(i, 1)
                b.Destroy(id)
            },
        }
        placed.set(actor, (p, r) => {
            position = p
            if (r !== null) { rotation = r; quat = null }
        })
        actors.push(actor)
        // An actor whose colours, texture or parts are refused is not left in the world.
        try {
            if (o.tint !== undefined) setTint(o.tint)
            if (o.flash !== undefined) setFlash(o.flash)
            if (o.shine !== undefined) setShine(o.shine)
            if (o.light !== undefined && o.light !== null) setLight(o.light)
            if (o.colors !== undefined) setColors(o.colors)
            if (o.texture !== undefined && o.texture !== null) setTexture(o.texture)
            for (const part of o.hide ?? []) showPart("hide", part, false)
        } catch (error) {
            actor.destroy()
            throw error
        }
        if (o.play) actor.play(o.play, { fade: 0 })
        return actor
    }

    const mesh = (o: MeshModelOptions, draw: MeshDrawOptions = {}): MeshModel => {
        if (typeof b.CreateMesh !== "function") {
            throw new Error("[oj] scene.mesh needs a newer OneJS: this host's ModelBridge cannot make a model from arrays (CreateMesh came after 3.9.18).")
        }
        if (draw.depthOnly === true && typeof b.SetDepthOnly !== "function") {
            throw new Error("[oj] scene.mesh depthOnly needs a newer OneJS: this host's ModelBridge cannot draw a mesh as depth alone (SetDepthOnly came after 3.9.18).")
        }
        const color = toRGBA(o.color ?? "#ffffff", "[oj] scene.mesh color")
        const look = meshLook(o, draw, b)
        for (const what of ["roughness", "metallic"] as const) {
            const v = o[what]
            if (v === undefined) continue
            if (typeof v !== "number" || !(v >= 0 && v <= 1)) throw new Error(`[oj] scene.mesh: ${what} is ${v}, and runs from 0 to 1`)
            if (typeof b.SetMeshSurface !== "function") throw new Error(`[oj] scene.mesh ${what} needs a newer OneJS: this host's ModelBridge cannot set it (it came with runtime 1.8).`)
        }
        for (const what of ["wrap", "backLight", "backLightColor", "backLightFocus", "edgeFade"] as const) {
            if (o[what] === undefined) continue
            if (what === "wrap" || what === "backLight") unitRange(o[what], `scene.mesh: ${what}`)
            if (what === "backLightFocus") powerRange(o[what], "scene.mesh: backLightFocus")
            if (what === "edgeFade") edgeRange(o[what], "scene.mesh: edgeFade")
            if (o.splat !== undefined) throw new Error(`[oj] scene.mesh: a splat is lit by its vertex normals, and takes no ${what}`)
            const method = what === "edgeFade" ? "SetMeshEdgeFade" : "SetMeshLeafLight"
            if (typeof b[method] !== "function") throw new Error(`[oj] scene.mesh ${what} needs a newer OneJS: this host's ModelBridge cannot draw it (it came with runtime 1.8).`)
        }
        let nearFade: [number, number] = [0, 0]
        if (o.nearFade !== undefined) {
            nearRange(o.nearFade, "scene.mesh: nearFade")
            if (o.splat !== undefined) throw new Error("[oj] scene.mesh: a splat is ground, and takes no nearFade")
            nearFade = [o.nearFade[0], o.nearFade[1]]
            if (nearFade[1] > 0 && !canNearFade()) throw new Error(NO_NEAR_FADE)
        }
        if (o.unlit !== undefined && typeof o.unlit !== "boolean") throw new Error(`[oj] scene.mesh: unlit is ${o.unlit}, and is true or false`)
        if (o.blend !== undefined && !BLENDS.includes(o.blend)) throw new Error(`[oj] scene.mesh: blend is ${JSON.stringify(o.blend)}, and is ${BLENDS.map((x) => `"${x}"`).join(", ")}`)
        const unlit = o.unlit === true, additive = o.blend === "add"
        const premultiplied = o.blend === "premultiplied" || o.blend === "premultipliedTexture"
        // Added or premultiplied: drawn after the opaques, whatever its alpha, with no depth or shadow.
        const blended = additive || premultiplied
        if (blended) {
            const why = additive
                ? "[oj] scene.mesh: blend \"add\" adds the mesh's colour to what is behind it, and"
                : `[oj] scene.mesh: blend "${o.blend}" lays the mesh over what is behind it or adds it, by its alpha, and`
            if (draw.depthOnly === true) throw new Error(`${why} a depthOnly mesh draws no colour`)
            if (o.cutout !== undefined) throw new Error(`${why} a cutout draws it opaque`)
            if (o.splat !== undefined) throw new Error(`${why} a splat is ground, drawn opaque`)
        }
        if (unlit && draw.depthOnly === true) throw new Error("[oj] scene.mesh: unlit draws a mesh's colour without light, and a depthOnly mesh draws no colour")
        for (const [given, method, what] of [[unlit, "SetMeshUnlit", "unlit"], [additive, "SetMeshAdditive", "blend \"add\""], [premultiplied, "SetMeshPremultiplied", `blend "${o.blend}"`]] as const) {
            if (given && typeof b[method] !== "function") throw new Error(`[oj] scene.mesh ${what} needs a newer OneJS: this host's ModelBridge cannot draw it (it came with runtime 1.10).`)
        }
        const fades = o.soften !== undefined || o.deepColor !== undefined
        let fade: [number, number, number, number, number, number] | null = null
        if (fades) {
            const what = o.soften !== undefined ? "soften" : "deepColor"
            const why = `[oj] scene.mesh: ${what} fades a see-through mesh by what is behind it, and`
            if (o.soften !== undefined && (typeof o.soften !== "number" || !(o.soften >= 0) || o.soften === Infinity)) throw new Error(`[oj] scene.mesh: soften is ${o.soften}, and is metres from 0`)
            const deep = o.deepColor
            if (deep !== undefined && (typeof deep?.metres !== "number" || !(deep.metres > 0) || deep.metres === Infinity)) throw new Error(`[oj] scene.mesh: deepColor's metres is ${deep?.metres}, and is metres above 0`)
            const deepRGBA = deep === undefined ? [0, 0, 0, 0] : toRGBA(deep.color, "[oj] scene.mesh deepColor color")
            if (!(color[3]! < 1) && !blended) throw new Error(`${why} this one draws opaque (its color's alpha is 1). Give its color an alpha below 1, or blend "add" or "premultiplied".`)
            if (o.cutout !== undefined) throw new Error(`${why} a cutout draws it opaque`)
            if (draw.depthOnly === true) throw new Error(`${why} a depthOnly mesh draws no colour`)
            if (typeof b.SetMeshDepthFade !== "function") throw new Error(`[oj] scene.mesh ${what} needs a newer OneJS: this host's ModelBridge cannot draw it (it came with runtime 1.8).`)
            fade = [o.soften ?? 0, deepRGBA[0]!, deepRGBA[1]!, deepRGBA[2]!, deepRGBA[3]!, deep?.metres ?? 0]
        }
        let normalMap: [Texture, number, number, number, number, number] | null = null
        if (o.normalMap !== undefined) {
            const n = o.normalMap
            const what = "[oj] scene.mesh normalMap"
            picture(n?.picture, "scene.mesh normalMap picture")
            if (o.uvs === undefined) throw new Error(`${what}: a normal map is read at the mesh's uvs, and it has none. Give uvs, two numbers a vertex.`)
            if (o.splat !== undefined) throw new Error(`${what}: a splat is lit by its vertex normals, and takes no normal map`)
            const tiling = tilingOf(n.tiling, "scene.mesh normalMap tiling")
            const scale = n.scale ?? 1
            if (typeof scale !== "number" || !Number.isFinite(scale)) throw new Error(`${what}: scale is ${scale}, and is a number`)
            const flow = n.flow ?? [0, 0]
            if (!Array.isArray(flow) || flow.length !== 2 || !flow.every((f) => typeof f === "number" && Number.isFinite(f))) throw new Error(`${what}: flow is [u, v], uvs a second`)
            if (typeof b.SetMeshNormalMap !== "function") throw new Error(`${what} needs a newer OneJS: this host's ModelBridge cannot draw it (it came with runtime 1.8).`)
            normalMap = [n.picture, tiling[0], tiling[1], scale, flow[0], flow[1]]
        }
        // Today's values unless given: a rough non-metal.
        let roughness = o.roughness ?? 1, metallic = o.metallic ?? 0
        let colorGiven: ColorInput = o.color ?? "#ffffff"
        const surfaceGiven = o.roughness !== undefined || o.metallic !== undefined
        let meshShine: [string, number] | null = null
        if (o.shine !== undefined) {
            meshShine = shineArgs(o.shine, "scene.mesh shine")
            if (o.splat !== undefined) throw new Error("[oj] scene.mesh shine: a splat ground has no shine")
            if (typeof b.SetMeshShine !== "function") throw new Error("[oj] scene.mesh shine needs a newer OneJS: this host's ModelBridge has no shine (it comes with runtime 1.11).")
        }
        // The leaf light as the bridge takes it: wrap, backLight, its focus, and its colour's sRGB.
        let leaf = { wrap: o.wrap ?? 0, backLight: o.backLight ?? 0, focus: o.backLightFocus ?? 4, color: o.backLightColor ?? ("#ffffff" as ColorInput) }
        const leafArgs = (l: typeof leaf, what: string) => [l.wrap, l.backLight, l.focus, ...toRGBA(l.color, `[oj] ${what}`).slice(0, 3)] as [number, number, number, number, number, number]
        leafArgs(leaf, "scene.mesh backLightColor")
        const leafGiven = leaf.wrap > 0 || leaf.backLight > 0
        let edgeFade: [number, number] = o.edgeFade === undefined ? [0, 0] : [o.edgeFade[0], o.edgeFade[1]]
        const edgeGiven = edgeFade[1] > 0
        const madeMetallic = metallic
        if (o.cutout !== undefined) {
            if (typeof o.cutout !== "number" || !(o.cutout >= 0 && o.cutout <= 1)) throw new Error(`[oj] scene.mesh: cutout is ${o.cutout}, and runs from 0 to 1`)
            if (look.splat !== null) throw new Error("[oj] scene.mesh: a splat has no alpha to cut out. Give cutout with a texture or vertex colours.")
        }
        if (o.twoSided !== undefined && typeof o.twoSided !== "boolean") throw new Error(`[oj] scene.mesh: twoSided is ${o.twoSided}, and is true or false`)
        const sways = o.sway !== undefined
        const swayLayers = sways && isSwayLayers(o.sway)
        for (const [given, method, what] of [[o.cutout !== undefined, "SetMeshCutout", "cutout"], [o.twoSided === true, "SetMeshTwoSided", "twoSided"], [sways, "SetMeshSway", "sway"]] as const) {
            if (given && typeof b[method] !== "function") throw new Error(`[oj] scene.mesh ${what} needs a newer OneJS: this host's ModelBridge cannot draw it (it came with runtime 1.7).`)
        }
        if (swayLayers && typeof b.SetMeshSwayLayers !== "function") throw new Error("[oj] scene.mesh sway in layers needs a newer OneJS: this host's ModelBridge cannot draw it (it came with runtime 1.8). Give sway as one number a vertex.")
        // The streams a model is made with are its streams for good.
        const normals = o.normals !== undefined, colors = o.colors !== undefined, uvs = o.uvs !== undefined
        let latest: { positions: Float32Array, indices: Uint32Array | Uint16Array, colors: Float32Array | null, weights: Float32Array | null } | null = null
        // Its first vertices, while OneJS holds no copy of them (SetMeshOnce): most meshes are never
        // set again, and in a browser OneJS's copies are in the 2 GB the whole game has, which these
        // are not. A later set fills what it leaves out from here, once; from then OneJS keeps its own.
        // Copies of the cart's arrays, which it may write over before that set.
        let first: MeshStreams | null = null
        const once = bridgeHas(b, "SetMeshOnce", () => b.SetMeshOnce(NO_MODEL, null, null, null, null, null, null, null))
        // Six arguments to a mesh without a splat or sway, as every OneJS before them takes.
        const send = (s: MeshStreams) => {
            const streams = [id, s.positions, s.indices, s.normals, s.colors, s.uvs]
            return String(sways ? b.SetMesh(...streams, s.weights, s.sway) : look.splat === null ? b.SetMesh(...streams) : b.SetMesh(...streams, s.weights))
        }
        const write = (d: MeshUpdate, weights: Numbers | undefined, sway: Numbers | SwayLayers | undefined, what: string) => {
            const positions = floats(d.positions, "positions", 3)
            if (positions === null) throw new Error(`[oj] ${what}: positions are required`)
            const indices = indexList(d.indices)
            const vertexColors = floats(d.colors, "colors", 1)
            if (weights !== undefined && look.splat === null) throw new Error(`[oj] ${what}: weights paint a splat, and this mesh was made without one`)
            const splatWeights = look.splat === null ? null : floats(weights, "weights", look.splat.layers.length)
            if (sway !== undefined && !sways) throw new Error(`[oj] ${what}: sway moves a mesh made with it, and this one was made without`)
            if (sway !== undefined && isSwayLayers(sway) !== swayLayers) throw new Error(`[oj] ${what}: this mesh was made with sway ${swayLayers ? "in layers" : "as one number a vertex"}, and takes it that way`)
            const swayed = !sways || sway === undefined ? null : swayLayers ? layered(sway as SwayLayers, positions.length / 3, what) : floats(sway as Numbers, "sway", 1)
            const streams: MeshStreams = { positions, indices, normals: floats(d.normals, "normals", 3), colors: vertexColors, uvs: floats(d.uvs, "uvs", 2), weights: splatWeights, sway: swayed }
            if (once && latest === null) {
                const problem = String(b.SetMeshOnce(id, positions, indices, streams.normals, vertexColors, streams.uvs, splatWeights, swayed))
                if (problem !== "") throw new Error(`[oj] ${what}: ${problem}`)
                first = ownStreams(streams, d, weights, sway)
                latest = { positions: first.positions, indices: first.indices!, colors: first.colors, weights: first.weights }
                return
            }
            // A stream left out stays, unless the number of vertices changed, which OneJS then says.
            const problem = send(first === null ? streams : refilled(streams, first))
            if (problem !== "") throw new Error(`[oj] ${what}: ${problem}`)
            first = null
            latest = { positions, indices: indices ?? latest!.indices, colors: vertexColors ?? latest?.colors ?? null, weights: splatWeights ?? latest?.weights ?? null }
        }
        // A picture onto the splat, or off it, kept only once the bridge took it.
        let shown: SplatPicture | null = null
        const showPicture = (p: SplatPicture | null, seconds: number, what: string) => {
            const splat = look.splat!
            const pictureId = p === null ? 0 : splatPictureId(p, what)
            if (pictureId === 0 && shown === null) return
            const problem = String(b.SetMeshSplatPicture(id, pictureId, ...splat.channels, ...splat.pictureFade, seconds))
            if (problem !== "") throw new Error(`[oj] ${what}: ${problem}`)
            shown = p
        }
        if (o.splat?.picture !== undefined) splatPictureId(o.splat.picture, "scene.mesh splat picture")
        const id: number = b.CreateMesh(normals, colors, uvs, ...color)
        try {
            if (draw.depthOnly === true && !b.SetDepthOnly(id)) {
                throw new Error("[oj] scene.mesh depthOnly: this host draws models with a renderer that cannot write depth without colour (HDRP), so it would be seen.")
            }
            // Before the vertices: a splat adds its weights to them.
            if (look.splat !== null) {
                const l = look.splat.layers
                const problem = String(b.SetMeshSplat(id, l[0], l[1] ?? null, l[2] ?? null, l[3] ?? null, ...look.splat.tiling, look.splat.heightBlend))
                if (problem !== "") throw new Error(`[oj] scene.mesh splat: ${problem}`)
                const t = look.splat.triplanar
                if (t.some((m) => m > 0)) {
                    const projected = String(b.SetMeshSplatTriplanar(id, t[0] ?? 0, t[1] ?? 0, t[2] ?? 0, t[3] ?? 0))
                    if (projected !== "") throw new Error(`[oj] scene.mesh splat triplanar: ${projected}`)
                }
                const far = look.splat.far
                if (far !== null) {
                    const faded = String(b.SetMeshSplatFar(id, far.fadeDistance, far.variation))
                    if (faded !== "") throw new Error(`[oj] scene.mesh splat: ${faded}`)
                }
                if (o.splat!.picture !== undefined) showPicture(o.splat!.picture, 0, "scene.mesh splat picture")
            }
            if (look.texture !== null) {
                const problem = String(b.SetMeshTexture(id, look.texture.texture, ...look.texture.tiling))
                if (problem !== "") throw new Error(`[oj] scene.mesh texture: ${problem}`)
            }
            if (look.flipbook !== null) {
                const f = look.flipbook
                let problem = String(b.SetMeshFlipbook(id, f.frames.length, f.seconds, ...f.tiling))
                for (let i = 0; i < f.frames.length && problem === ""; i++) problem = String(b.SetMeshFlipbookFrame(id, i, f.frames[i]))
                if (problem !== "") throw new Error(`[oj] scene.mesh texture: ${problem}`)
            }
            // After the splat, whose material they are set on, and before the vertices: sway adds a stream to them.
            const looks: [boolean, () => unknown, string][] = [
                [o.cutout !== undefined, () => b.SetMeshCutout(id, o.cutout), "cutout"],
                [o.twoSided === true, () => b.SetMeshTwoSided(id), "twoSided"],
                [unlit, () => b.SetMeshUnlit(id), "unlit"],
                // Before the fades, which take an added or premultiplied mesh whatever its alpha.
                [additive, () => b.SetMeshAdditive(id), "blend"],
                [premultiplied, () => b.SetMeshPremultiplied(id, o.blend === "premultipliedTexture"), "blend"],
                [sways, () => swayLayers ? b.SetMeshSwayLayers(id) : b.SetMeshSway(id), "sway"],
                [surfaceGiven, () => b.SetMeshSurface(id, roughness, metallic), o.roughness !== undefined ? "roughness" : "metallic"],
                [fade !== null, () => b.SetMeshDepthFade(id, ...fade!), o.soften !== undefined ? "soften" : "deepColor"],
                [leafGiven, () => b.SetMeshLeafLight(id, ...leafArgs(leaf, "scene.mesh backLightColor")), o.wrap !== undefined ? "wrap" : "backLight"],
                [edgeGiven, () => b.SetMeshEdgeFade(id, ...edgeFade), "edgeFade"],
                [nearFade[1] > 0, () => b.SetMeshNearFade(id, ...nearFade), "nearFade"],
                [normalMap !== null, () => b.SetMeshNormalMap(id, ...normalMap!), "normalMap"],
                [meshShine !== null, () => b.SetMeshShine(id, ...meshShine!), "shine"],
            ]
            for (const [given, apply, what] of looks) {
                if (!given) continue
                const problem = String(apply())
                if (problem !== "") throw new Error(`[oj] scene.mesh ${what}: ${problem}`)
            }
            write(o, o.splat?.weights, o.sway, "scene.mesh")
        } catch (e) {
            b.Unload(id)
            throw e
        }
        const made = {
            collider: false,
            triangles: () => ({
                vertices: latest!.positions.slice(),
                indices: latest!.indices instanceof Uint32Array ? latest!.indices.slice() : Uint32Array.from(latest!.indices),
            }),
        }
        const live = () => {
            if (generationOf.get(model) !== generation) throw new Error("[oj] this mesh was made for a scene that is gone. Make it again with scene.mesh once the scene is live.")
        }
        // A surface value after creation: checked, sent, and kept only once the bridge took it.
        const surface = (what: "roughness" | "metallic", v: number) => {
            live()
            if (typeof v !== "number" || !(v >= 0 && v <= 1)) throw new Error(`[oj] mesh.${what} is ${v}, and runs from 0 to 1`)
            if (typeof b.SetMeshSurface !== "function") throw new Error(`[oj] mesh.${what} needs a newer OneJS: this host's ModelBridge cannot set it (it came with runtime 1.8).`)
            const next = what === "roughness" ? [v, metallic] : [roughness, v]
            const problem = String(b.SetMeshSurface(id, next[0], next[1]))
            if (problem !== "") throw new Error(`[oj] mesh.${what}: ${problem}`)
            ;[roughness, metallic] = next as [number, number]
        }
        // The leaf light after creation, as the surface: checked, sent, and kept only once the bridge took it.
        const leafLight = <K extends keyof typeof leaf>(what: K, name: string, v: (typeof leaf)[K]) => {
            live()
            if (name === "wrap" || name === "backLight") unitRange(v, `mesh.${name}`)
            if (name === "backLightFocus") powerRange(v, "mesh.backLightFocus")
            if (look.splat !== null) throw new Error(`[oj] mesh.${name}: a splat is lit by its vertex normals, and takes no ${name}`)
            if (typeof b.SetMeshLeafLight !== "function") throw new Error(`[oj] mesh.${name} needs a newer OneJS: this host's ModelBridge cannot draw it (it came with runtime 1.8).`)
            const next = { ...leaf, [what]: v }
            const problem = String(b.SetMeshLeafLight(id, ...leafArgs(next, `mesh.${name}`)))
            if (problem !== "") throw new Error(`[oj] mesh.${name}: ${problem}`)
            leaf = next
        }
        const model: MeshModel = Object.freeze({
            id,
            clips: Object.freeze([]) as readonly string[],
            joints: Object.freeze([]) as readonly string[],
            parts: Object.freeze([]) as readonly string[],
            get texture() { return look.texture?.texture ?? null },
            get height() { return Number(b.Height(id)) },
            get color() { return colorGiven },
            set color(c: ColorInput) {
                live()
                const rgba = toRGBA(c, "[oj] mesh.color")
                if (typeof b.SetMeshColor !== "function") throw new Error("[oj] mesh.color needs a newer OneJS: this host's ModelBridge cannot change a mesh's colour (it came with runtime 1.8).")
                const problem = String(b.SetMeshColor(id, ...rgba))
                if (problem !== "") throw new Error(`[oj] mesh.color: ${problem}`)
                colorGiven = c
            },
            get roughness() { return roughness },
            set roughness(v: number) { surface("roughness", v) },
            get metallic() { return metallic },
            set metallic(v: number) { surface("metallic", v) },
            get wrap() { return leaf.wrap },
            set wrap(v: number) { leafLight("wrap", "wrap", v) },
            get backLight() { return leaf.backLight },
            set backLight(v: number) { leafLight("backLight", "backLight", v) },
            get backLightColor() { return leaf.color },
            set backLightColor(c: ColorInput) { leafLight("color", "backLightColor", c) },
            get backLightFocus() { return leaf.focus },
            set backLightFocus(v: number) { leafLight("focus", "backLightFocus", v) },
            get nearFade() { return [nearFade[0], nearFade[1]] as [number, number] },
            set nearFade(v: [number, number]) {
                live()
                nearRange(v, "mesh.nearFade")
                if (look.splat !== null) throw new Error("[oj] mesh.nearFade: a splat is ground, and takes no nearFade")
                if (!canNearFade()) throw new Error(NO_NEAR_FADE)
                const problem = String(b.SetMeshNearFade(id, v[0], v[1]))
                if (problem !== "") throw new Error(`[oj] mesh.nearFade: ${problem}`)
                nearFade = [v[0], v[1]]
            },
            get edgeFade() { return [edgeFade[0], edgeFade[1]] as [number, number] },
            set edgeFade(v: [number, number]) {
                live()
                edgeRange(v, "mesh.edgeFade")
                if (look.splat !== null) throw new Error("[oj] mesh.edgeFade: a splat is lit by its vertex normals, and takes no edgeFade")
                if (typeof b.SetMeshEdgeFade !== "function") throw new Error("[oj] mesh.edgeFade needs a newer OneJS: this host's ModelBridge cannot draw it (it came with runtime 1.8).")
                const problem = String(b.SetMeshEdgeFade(id, v[0], v[1]))
                if (problem !== "") throw new Error(`[oj] mesh.edgeFade: ${problem}`)
                edgeFade = [v[0], v[1]]
            },
            get splatPicture() { return shown !== null && splatPictures.has(shown) ? shown : null },
            set splatPicture(p: SplatPicture | null) {
                live()
                if (look.splat === null) throw new Error("[oj] mesh.splatPicture paints a splat, and this mesh was made without one")
                // One destroyed was taken off as it went.
                if (shown !== null && !splatPictures.has(shown)) shown = null
                showPicture(p, PICTURE_ARRIVES, "mesh.splatPicture")
            },
            set(d: MeshUpdate) {
                live()
                if (made.collider) throw new Error("[oj] this mesh is a physics collider, which keeps the shape it was made with. Draw what moves with a second scene.mesh, and leave the collider as it is.")
                write(d, d.weights, d.sway, "mesh.set")
                // Its unwrap was of the old triangles; OneJS drew it unbaked as it took the new ones.
                baker.forget(model)
            },
            destroy() {
                if (generationOf.get(model) !== generation) return
                if (!b.Unload(id)) console.warn("[oj] this mesh is still in the scene, so it stays. Destroy its actors first.")
            },
        })
        generationOf.set(model, generation)
        arrayModels.set(model, made)
        bakeReads.set(model, () => {
            if (first === null) return
            const problem = send(first)
            if (problem !== "") throw new Error(`[oj] scene.bake: a mesh could not be read back: ${problem}`)
            first = null
        })
        meshBytes.set(model, () => {
            // Its colour, then its streams, each after its length: what its light depends on. A
            // textured or painted mesh adds what it was painted with, since the bake bounces it.
            const parts: ArrayBufferView[] = [new Float32Array(color), latest!.positions, latest!.indices, latest!.colors ?? new Float32Array(0)]
            if (look.fingerprint !== "") parts.push(utf16(look.fingerprint), latest!.weights ?? new Float32Array(0))
            // The bake reads a metal's metallic; a mesh made without one keeps a 1.7 mesh's bytes.
            if (madeMetallic !== 0) parts.push(new Float32Array([madeMetallic]))
            const out = new Uint8Array(parts.reduce((n, p) => n + 4 + p.byteLength, 0))
            const view = new DataView(out.buffer)
            let at = 0
            for (const p of parts) {
                view.setUint32(at, p.byteLength, true)
                out.set(new Uint8Array(p.buffer, p.byteOffset, p.byteLength), at + 4)
                at += 4 + p.byteLength
            }
            return out
        })
        if (draw.depthOnly === true || blended) unbaked.add(model)
        // The wind's clock is the scene's: a flowing normal map slides by it as a sway moves by it.
        // A flipbook plays by it too.
        if (sways || (normalMap !== null && (normalMap[4] !== 0 || normalMap[5] !== 0)) || look.flipbook !== null) swaying = true
        return model
    }

    const splatPicture = (o: SplatPictureData & { size: number }): SplatPicture => {
        const what = "scene.splatPicture"
        if (o === null || typeof o !== "object") throw new Error(`[oj] ${what} is made from { size, weights, colors }`)
        const { size } = o
        if (!Number.isInteger(size) || size < 2 || size > 513) throw new Error(`[oj] ${what}: size is ${size}, the dots along a side, a whole number from 2 to 513`)
        if (o.weights === undefined) throw new Error(`[oj] ${what}: weights are required, four bytes a dot`)
        const weights = dots(o.weights, "weights", size, what), colors = dots(o.colors, "colors", size, what)
        if (!bridgeHas(b, "DestroySplatPicture", () => b.DestroySplatPicture(0))) {
            throw new Error(`[oj] ${what} needs a newer OneJS: this host's ModelBridge paints a splat by its vertices alone (it came with runtime 1.18).`)
        }
        const id = Number(b.CreateSplatPicture(size))
        const send = (w: Uint8Array | null, c: Uint8Array | null, by: string) => {
            const problem = String(b.SetSplatPicture(id, w, c))
            if (problem !== "") throw new Error(`[oj] ${by}: ${problem}`)
        }
        try {
            send(weights, colors, what)
        } catch (e) {
            b.DestroySplatPicture(id)
            throw e
        }
        const made: SplatPicture = Object.freeze({
            size,
            set(d: Partial<SplatPictureData>) {
                splatPictureId(made, "picture.set: this picture")
                const w = dots(d.weights, "weights", size, "picture.set"), c = dots(d.colors, "colors", size, "picture.set")
                if (w !== null || c !== null) send(w, c, "picture.set")
            },
            destroy() {
                const known = splatPictures.get(made)
                if (known === undefined) return
                splatPictures.delete(made)
                if (known.generation === generation) b.DestroySplatPicture(id)
            },
        })
        splatPictures.set(made, { id, generation })
        return made
    }

    const scatter = (model: Model, copies: readonly ScatterCopy[] | Float32Array, options: ScatterOptions = {}): Scatter => {
        if (generationOf.get(model) !== generation) {
            throw new Error("[oj] scene.scatter: this model was made for a scene that is gone. Load it again once the scene is live.")
        }
        checkNotFreed(model, "scene.scatter")
        if (typeof b.Scatter !== "function") {
            throw new Error("[oj] scene.scatter needs a newer OneJS: this host's ModelBridge has no Scatter (it came after 3.9.18).")
        }
        if (options.stride !== undefined && options.stride !== 5 && options.stride !== 10) throw new Error(`[oj] scene.scatter: stride is ${options.stride}, and is 5 (x, y, z, yaw, scale) or 10 (x, y, z, yaw, pitch, roll, scale, r, g, b)`)
        const range = scatterRange(options)
        let data: Float32Array
        let stride: 5 | 10
        if (copies instanceof Float32Array) {
            stride = options.stride ?? 5
            if (copies.length % stride !== 0) {
                throw new Error(stride === 5
                    ? `[oj] scene.scatter: a Float32Array of copies is five numbers a copy (x, y, z, yaw, scale), and this one has ${copies.length}. Ten a copy, with pitch, roll and a tint, take { stride: 10 }.`
                    : `[oj] scene.scatter: with { stride: 10 } a copy is ten numbers (x, y, z, yaw, pitch, roll, scale, r, g, b), and this Float32Array has ${copies.length}`)
            }
            data = copies
        } else if (Array.isArray(copies)) {
            // Ten a copy when any copy is tilted or tinted, so a list of { x, z } crosses as it always did.
            stride = options.stride ?? (copies.some((c) => c?.pitch !== undefined || c?.roll !== undefined || c?.tint !== undefined) ? 10 : 5)
            data = new Float32Array(copies.length * stride)
            for (let i = 0, at = 0; i < copies.length; i++, at += stride) {
                const c = copies[i]!
                if (typeof c?.x !== "number" || typeof c?.z !== "number") throw new Error(`[oj] scene.scatter: copy ${i} needs an x and a z`)
                data[at] = c.x
                data[at + 1] = c.y ?? 0
                data[at + 2] = c.z
                data[at + 3] = c.yaw ?? 0
                if (stride === 5) {
                    data[at + 4] = c.scale ?? 1
                    continue
                }
                data[at + 4] = c.pitch ?? 0
                data[at + 5] = c.roll ?? 0
                data[at + 6] = c.scale ?? 1
                const [r, g, bl] = c.tint === undefined ? [1, 1, 1] : rgb(c.tint, `scatter copy ${i} tint`)
                data[at + 7] = r
                data[at + 8] = g
                data[at + 9] = bl
            }
        } else {
            throw new Error("[oj] scene.scatter: copies are a list of { x, z } or a Float32Array, five numbers a copy")
        }
        if ((stride === 10 || range !== null) && typeof b.ScatterWith !== "function") {
            throw new Error(`[oj] scene.scatter ${stride === 10 ? "pitch, roll and tint" : "from, to and fade"} need a newer OneJS: this host's ModelBridge has no ScatterWith (it came with runtime 1.7).`)
        }
        const id: number = stride === 5 && range === null ? b.Scatter(model.id, data) : b.ScatterWith(model.id, data, stride, ...(range ?? [0, Infinity, 0]))
        if (id === 0) throw new Error("[oj] scene.scatter: this model has a skinned mesh, and scattered copies never move. Spawn it instead.")
        const born = generation
        let alive = true
        let cast = options.castShadows ?? true
        let receive = options.receiveShadows ?? true
        let visible = true
        const live = () => alive && born === generation
        // Asked first and kept after, so a host that refuses leaves the scatter as it was.
        const shadows = (c: boolean, r: boolean) => {
            if (typeof b.SetScatterShadows !== "function") throw new Error("[oj] scatter castShadows and receiveShadows need a newer OneJS: this host's ModelBridge cannot turn a scatter's shadows off (they came with runtime 1.8).")
            b.SetScatterShadows(id, c, r)
            cast = c
            receive = r
        }
        // Kept as given: the copies are baked from these numbers, so a cart reusing its array cannot move them.
        scatters.set(id, { model, data: data.slice(), stride })
        if (!cast || !receive) {
            try {
                shadows(cast, receive)
            } catch (e) {
                b.DestroyScatter(id)
                scatters.delete(id)
                throw e
            }
        }
        return Object.freeze({
            count: data.length / stride,
            get castShadows() { return cast },
            set castShadows(on: boolean) {
                if (live() && on !== cast) shadows(on, receive)
            },
            get receiveShadows() { return receive },
            set receiveShadows(on: boolean) {
                if (live() && on !== receive) shadows(cast, on)
            },
            get visible() { return visible },
            set visible(on: boolean) {
                if (!live() || on === visible) return
                if (typeof b.SetScatterVisible !== "function") throw new Error("[oj] scatter.visible needs a newer OneJS: this host's ModelBridge cannot hide a scatter (it came with runtime 1.8).")
                visible = on
                b.SetScatterVisible(id, visible)
            },
            destroy() {
                if (!alive || born !== generation) return
                alive = false
                scatters.delete(id)
                b.DestroyScatter(id)
            },
        })
    }

    // A texture the bridge lends while a program reads it. Each counts the
    // readers this scene gave it, so a release after the scene is gone, or one
    // too many, never takes a reader from the next scene.
    const lend = (what: string, name: string, missing: string): LentTexture => {
        let readers = 0
        return Object.freeze({
            [LENT_TEXTURE]: true as const,
            acquire() {
                if (disposed) return null
                const lent = bridgeCall(b, `Acquire${name}`, () => b[`Acquire${name}`](), () => {
                    if (!saidNoLender.has(name)) console.warn(`[oj] ${what} needs a newer OneJS: this host's ModelBridge cannot ${missing}, so the program reads nothing.`)
                    saidNoLender.add(name)
                    return undefined
                })
                if (lent === undefined) return null
                readers++
                return lent
            },
            release() {
                if (disposed || readers === 0) return
                readers--
                b[`Release${name}`]()
            },
        })
    }
    const texture: SceneTexture = lend("scene.texture", "SceneTexture", "draw the scene into a texture (it came after 3.9.18)")
    const depth: SceneDepth = lend("scene.depth", "SceneDepth", "draw the scene's depth (it came after 3.9.18)")

    const pointLight = (o: PointLightOptions): PointLight => {
        let position = vec3(o.position)
        let color = o.color ?? d.pointLight.color
        let intensity = o.intensity ?? d.pointLight.intensity
        let range = o.range ?? d.pointLight.range
        const id: number = b.AddPointLight(...position, ...rgb(color, "point light color"), intensity, range)
        const retune = () => b.SetLight(id, ...rgb(color), intensity, range)
        return {
            id,
            get position() { return position },
            set position(p: Vec3) { position = vec3(p); b.PlaceLight(id, ...position) },
            get color() { return color },
            set color(c: ColorInput) { rgb(c, "point light color"); color = c; retune() },
            get intensity() { return intensity },
            set intensity(i: number) { intensity = i; retune() },
            get range() { return range },
            set range(r: number) { range = r; retune() },
            destroy() { b.DestroyLight(id) },
        }
    }

    /**
     * Every frame until stopped: the runtime's frames, or the host's own
     * outside a container. The callback gets the real interval that ended
     * with the frame, in ms, or null where there is none yet.
     */
    const everyFrame = (callback: (intervalMs: number | null) => void): (() => void) => {
        if (runtime) return runtime.onFrame((_dt, realDt) => callback(realDt * 1000))
        let on = true
        let last: number | null = null
        const loop = (now: number) => {
            if (!on) return
            callback(last === null ? null : now - last)
            last = now
            if (on) globalThis.requestAnimationFrame(loop)
        }
        globalThis.requestAnimationFrame(loop)
        return () => { on = false }
    }

    const bakeItems = (): BakeItem[] => {
        const still = stillActors()
        const items: BakeItem[] = []
        for (const a of actors) {
            if ((statics.has(a.id) || still.has(a)) && !unbaked.has(a.model)) {
                items.push({ model: a.model, position: a.position, rotation: a.rotation, scale: a.scale, actor: a.id })
            }
        }
        for (const [id, s] of scatters) {
            if (unbaked.has(s.model)) continue
            const d = s.data, tilted = s.stride === 10
            for (let i = 0, at = 0; at < d.length; i++, at += s.stride) {
                const rotation = { yaw: d[at + 3]!, pitch: tilted ? d[at + 4]! : 0, roll: tilted ? d[at + 5]! : 0 }
                items.push({ model: s.model, position: [d[at]!, d[at + 1]!, d[at + 2]!], rotation, scale: d[at + (tilted ? 6 : 4)]!, copy: [id, i] })
            }
        }
        return items
    }

    // A file model's hash, read once a scene where the build's file map does not carry it.
    const fileShas = new Map<Model, Promise<string>>()
    const identify = async (model: Model): Promise<{ name: string, sha: string }> => {
        const packed = packedModelIdentity.get(model)
        if (packed !== undefined) return packed
        const name = modelNames.get(model)
        if (name === undefined) return { name: "scene.mesh", sha: await sha256(meshBytes.get(model)?.() ?? new Uint8Array(0), b) }
        const mapped = assetInfo(name)?.sha256
        if (mapped !== undefined) return { name, sha: mapped }
        let sha = fileShas.get(model)
        if (sha === undefined) {
            // On disk, OneJS hashes the file where it is; elsewhere its bytes come to the host's digest.
            const file = assetFile(name)
            sha = file !== null && typeof b.FileSha256 === "function"
                ? Promise.resolve().then(() => String(b.FileSha256(file)))
                : loadAssetBytes(name).then((bytes) => sha256(bytes, b))
            fileShas.set(model, sha)
        }
        return { name, sha: await sha }
    }

    const baker = sceneBaker({
        bridge: b,
        items: bakeItems,
        identify,
        readable: (model) => bakeReads.get(model)?.(),
        lights: () => ({
            sun: sunNow === null ? null : { direction: sunNow.direction, color: rgb(sunNow.color), intensity: sunNow.intensity },
            ambient: { sky: scaled(ambientNow.sky), ground: scaled(ambientNow.ground) },
        }),
        everyFrame,
        disposed: () => disposed,
    })
    const scaled = (c: ColorInput) => rgb(c).map((x) => x * ambientNow.intensity) as [number, number, number]

    const scene: Scene = {
        spawn,
        mesh,
        splatPicture,
        scatter,
        texture,
        depth,
        gpuParticles: (o: GpuParticlesOptions) => makeGpuParticles(b, o, () => !disposed),
        get canNearFade() { return canNearFade() },
        get canTurnJoints() { return canTurnJoints() },
        turnJoints(turns) {
            if (!(turns instanceof Float32Array) || turns.length % 6 !== 0) throw new Error("[oj] scene.turnJoints takes a Float32Array of six numbers a turn: actor.id, the joint's place in model.joints, and a quaternion x, y, z, w")
            if (turns.length > 0 && !disposed && canTurnJoints()) b.TurnJoints(turns)
        },
        readJoints(asks, out) {
            if (!(asks instanceof Float32Array) || asks.length % 2 !== 0) throw new Error("[oj] scene.readJoints takes a Float32Array of two numbers a joint: actor.id and the joint's place in model.joints")
            const numbers = asks.length / 2 * 7
            if (!(out instanceof Float32Array) || out.length < numbers) throw new Error(`[oj] scene.readJoints: out holds seven numbers a joint, so a Float32Array of ${numbers} here`)
            if (asks.length === 0) return out
            if (disposed || !canTurnJoints()) return out.fill(0, 0, numbers)
            out.set(new Float32Array(fromBits(b.ReadJoints(asks))))
            return out
        },
        pointLight,
        bake: ((first?: string | BakeOptions, options?: BakeOptions) => { sendMoves(); return baker.bake(first, options) }) as Scene["bake"],
        clearLight: baker.clearLight,
        pick(x, y) {
            sendMoves()
            const id = b.Pick(rootElement(), x, y)
            return actors.find((a) => a.id === id) ?? null
        },
        camera,
        sun(o) {
            const next = o === false ? null : { ...(sunNow ?? d.sun), ...o }
            if (next !== null) {
                rgb(next.color, "sun color")
                sunShadowsOf(next.shadows, b)
            }
            sunNow = next
            applySun()
        },
        ambient(o) {
            const next = { ...ambientNow, ...o }
            rgb(next.sky, "ambient sky")
            rgb(next.ground, "ambient ground")
            if (o.occlusion !== undefined) occlusionArgs(o.occlusion)
            ambientNow = next
            applyAmbient()
            if (o.occlusion !== undefined) applyOcclusion(o.occlusion)
        },
        waterline(o) {
            if (o === false) {
                waterlineNow = null
                bridgeCall(b, "SetWaterline", () => b.SetWaterline(false, 0, 0, 0, 0, 0), () => "")
                return
            }
            if (o === null || typeof o !== "object") throw new Error(`[oj] scene.waterline is ${String(o)}, and is { y, color, strength } or false`)
            const next = { strength: 0.5, ...waterlineNow, ...o }
            if (typeof next.y !== "number" || !Number.isFinite(next.y)) throw new Error(`[oj] scene.waterline: y is ${next.y}, the water's height in metres`)
            if (next.color === undefined) throw new Error("[oj] scene.waterline: give the colour below it, color")
            const sent = rgb(next.color, "waterline color")
            if (typeof next.strength !== "number" || !(next.strength >= 0 && next.strength <= 1)) throw new Error(`[oj] scene.waterline: strength is ${next.strength}, and runs from 0 to 1`)
            if (typeof b.SetWaterline !== "function") throw new Error("[oj] scene.waterline needs a newer OneJS: this host's ModelBridge has no waterline (it came with runtime 1.10).")
            const problem = String(b.SetWaterline(true, next.y, ...sent, next.strength))
            if (problem !== "") throw new Error(`[oj] scene.waterline: ${problem}`)
            waterlineNow = next
        },
        background(color) {
            const parsed = rgb(color, "background")
            backgroundColor = color
            b.SetBackground(...parsed)
            // Fog with no colour of its own is the background's, so it follows.
            if (fogNow !== null && fogNow.color === undefined) applyFog()
        },
        fog(o) {
            fogNow = o === false ? null : nextFog(fogNow, o, d)
            applyFog()
        },
        wind(o) {
            windNow = nextWind(windNow, o)
            applyWind(true)
        },
        sky(o = {}) {
            skyNow = o === false ? null : nextSky(skyNow, o, d)
            applySky()
            // Fog with no colour of its own is the sky's horizon, so it follows.
            if (fogNow !== null && fogNow.color === undefined) applyFog()
        },
        get reflections() { return reflectionsNow },
        set reflections(v: Reflections) {
            reflectionsNow = checkReflections(v)
            applyReflections()
        },
        get shine() { return shineNow },
        set shine(v: ShinePictures | null) { applyShine(v) },
        get paused() { return paused },
        set paused(on: boolean) {
            if (on === paused) return
            paused = on
            for (const a of actors) b.SetSpeed(a.id, rateOf(a.id))
        },
        get speed() { return rate },
        set speed(s: number) {
            if (typeof s !== "number" || !Number.isFinite(s) || s < 0) throw new Error(`[oj] scene.speed takes a number from 0 up, and got ${s}`)
            if (s === rate) return
            rate = s
            if (!paused) for (const a of actors) b.SetSpeed(a.id, rateOf(a.id))
        },
        // A copy, so `for (const a of scene.actors) a.destroy()` reaches every actor.
        get actors() { return actors.slice() },
        get drawCounts() {
            const draws = bridgeCall(b, "DrawCalls", () => Number(b.DrawCalls()), () => {
                if (!saidNoDrawCounts) console.warn("[oj] scene.drawCounts needs a newer OneJS: this host's ModelBridge counts no draws.")
                saidNoDrawCounts = true
                return null
            })
            if (draws === null) return null
            const setPasses = Number(b.SetPassCalls())
            return draws < 0 || setPasses < 0 ? null : { draws, setPasses }
        },
    }
    let disposed = false
    const dispose = () => {
        if (disposed) return
        disposed = true
        stopFrame?.()
        stopFrameEnd?.()
        carriedBy.clear()
        moved.clear()
        resized.clear()
        baker.dispose()
        for (const f of fades.values()) f.done()
        fades.clear()
        actors.length = 0
        speeds.clear()
        generation++
        loads.clear()
        packLoads.clear()
        b.DisposeAll()
        if (live?.dispose === dispose) setLive(null)
    }
    setLive({ dispose, runtime })
    return { scene, dispose }
}

// The leaf light's and edge fade's ranges, as ModelBridge refuses them, said in the cart's words.
function unitRange(v: unknown, what: string) {
    if (typeof v !== "number" || !(v >= 0 && v <= 1)) throw new Error(`[oj] ${what} is ${v}, and runs from 0 to 1`)
}
function powerRange(v: unknown, what: string) {
    if (typeof v !== "number" || !(v >= 1 && v <= 16)) throw new Error(`[oj] ${what} is ${v}, and runs from 1 to 16`)
}
function edgeRange(v: unknown, what: string) {
    const ok = Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "number")
        && ((v[0] === 0 && v[1] === 0) || (v[0] >= 0 && v[1] > v[0] && v[1] <= 1))
    if (!ok) throw new Error(`[oj] ${what} is ${JSON.stringify(v)}, and is [start, end] with 0 <= start < end <= 1, or [0, 0] for none`)
}

function nearRange(v: unknown, what: string) {
    const ok = Array.isArray(v) && v.length === 2 && v.every((x) => Number.isFinite(x))
        && ((v[0] === 0 && v[1] === 0) || (v[0] >= 0 && v[1] > v[0]))
    if (!ok) throw new Error(`[oj] ${what} is ${JSON.stringify(v)}, and is [start, end] in metres with 0 <= start < end, or [0, 0] for none`)
}
const NO_NEAR_FADE = "[oj] a mesh's nearFade needs a newer OneJS: this host's ModelBridge cannot draw it. Ask scene.canNearFade first."

// Sway in layers, as against one number a vertex.
function isSwayLayers(sway: unknown): sway is SwayLayers {
    return typeof sway === "object" && sway !== null && !Array.isArray(sway) && !ArrayBuffer.isView(sway)
}

// A layered sway as ModelBridge takes it: trunk, limb, leaf and both phases, four a vertex, 0
// for a layer left out. The phases share the fourth: the limb's in 256ths of a turn as its whole
// part, the card's as its fraction (ModelWind.hlsl's ModelSwayedLayered).
function layered(sway: SwayLayers, count: number, what: string): Float32Array {
    const names = ["trunk", "limb", "leaf", "phase", "leafPhase"] as const
    for (const k of Object.keys(sway)) {
        if (!(names as readonly string[]).includes(k)) throw new Error(`[oj] ${what}: sway has ${k}, and its layers are trunk, limb, leaf, phase and leafPhase`)
    }
    const layers = names.map((k) => floats(sway[k], `sway.${k}`, 1))
    if (layers.every((l) => l === null)) throw new Error(`[oj] ${what}: sway in layers names none; give trunk, limb, leaf, phase or leafPhase, one a vertex`)
    layers.forEach((l, i) => {
        if (l !== null && l.length !== count) throw new Error(`[oj] ${what}: sway.${names[i]} has ${l.length} numbers for ${count} vertices`)
    })
    const [trunk, limb, leaf, phase, leafPhase] = layers
    const turn = (x: number) => x - Math.floor(x)
    const out = new Float32Array(count * 4)
    for (let v = 0; v < count; v++) {
        out[v * 4] = trunk ? trunk[v]! : 0
        out[v * 4 + 1] = limb ? limb[v]! : 0
        out[v * 4 + 2] = leaf ? leaf[v]! : 0
        const limbTurns = phase ? Math.round(turn(phase[v]!) * 256) % 256 : 0
        out[v * 4 + 3] = limbTurns + (leafPhase ? Math.min(turn(leafPhase[v]!), 0.999) : 0)
    }
    return out
}
