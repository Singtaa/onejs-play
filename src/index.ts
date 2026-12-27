/**
 * oj: the container runtime for OJPlay.
 *
 * Published to npm as "ojplay" (formerly "onejs-play") and imported as "oj" through an esbuild
 * alias, the same mechanism OneJS already uses to dedupe React. The alias ships
 * in the scaffolded esbuild config, so it survives eject.
 *
 * THE DESIGN RULE
 * oj is a strict subset of OneJS, never a variant. Everything here also works
 * in a normal Unity OneJS project, so ejecting a game is: copy the file into a
 * scene folder, npm i, build. If a feature cannot work both places it is cut,
 * or it degrades to a documented no-op after eject.
 *
 * WHAT IS DELIBERATELY NOT RE-EXPORTED FROM onejs-react
 * A container game is not meant to reach CS.*, so anything whose public API
 * requires building or receiving a C# object is left out rather than shipped as
 * a runtime landmine:
 *
 *   Vector2, Color                 type aliases to CS types. oj shadows both
 *                                  with real JS classes (see vec.ts, color.ts).
 *   Angle, ArcDirection,
 *   Painter2D,
 *   MeshGenerationContext          raw painter interop types. Use the batched
 *                                  Painter, which takes plain numbers.
 *   useVectorContent               the raw painter path. oj's Transform2D
 *                                  is onejs-react's with point() returning
 *                                  oj's Vector2 instead of a CS one.
 *   render, unmount                mount is a cart's entry point, and a cart
 *                                  cannot reach the root these need.
 *   registerElement,
 *   createComponent                register arbitrary C# types as elements.
 *   useFrameSync, useEventSync,
 *   useThrottledSync, toArray      C# interop hooks. There is no C# to sync to.
 *   toWire, unmountAll,
 *   getDebugInfo                   internal surfaces, not game API.
 *
 * Container-side machinery (the global shadowing, the input backend) lives in
 * ojplay/container, not here. A game never imports it.
 *
 * Filtering this list is necessary and nowhere near sufficient. The OneJS
 * bootstrap puts CS, useExtensions and about 35 other names straight onto the
 * embedding page's globalThis, so a game reaches them without importing
 * anything at all. sandbox.ts is the half that deals with those, and the
 * container has to use it; measured numbers are in Tools/container-spike.
 *
 * Both halves are compatibility and ergonomics decisions, not security ones.
 * The iframe sandbox and the CSP on the game origin are what keep the platform
 * safe. These keep it changeable.
 */

// stage

export type { Stage } from "./stage"

// entry point and frame clock

export { mount, useStage, useLateFrame } from "./mount"
export { useFrame } from "onejs-react"

// What is alive and what it costs, for finding what a game never let go of.
export { memoryCounts } from "./memory"
export type { MemoryCounts, MemoryKind, MemoryEntry } from "./memory"

// transforms

export { Transform2D, TransformedPath } from "./transform"
export type { PathSink } from "./transform"

// input
//
// onejs-unity's input module, unchanged. A container game and a normal OneJS
// project call the same API; only the backend behind it differs. See
// onejs-unity/input/backend.ts and ./input.ts.

export { input, resolveKeyName, keyNameFromDomCode } from "onejs-unity/input"
export type { Keyboard, Mouse, Gamepad, Touch, PointerType } from "onejs-unity/input"
export { claimKeys } from "./claim-keys"

// Sound, over Unity's AudioSource rather than WebAudio. WebAudio exists only in
// a browser, so a game built on it could never leave the web, which is why the
// container shadows it. Same API and same behaviour on every platform.
export { audio, useSound } from "./audio"
export type { Sound, Voice, PlayOptions } from "onejs-unity/audio"

// 2D physics: the 3D family's names, in stage pixels with y down. The engine
// (Rapier's 2D build, as WebAssembly) is loaded the first time a cart makes a
// 2D world, and the elements bodies carry move in one crossing a frame.
export { useWorld2D } from "./physics2d/use-world-2d"
export { createWorld2D, shape2D, WORLD2D_DEFAULTS } from "./physics2d/world"
export type {
    World2D, World2DOptions, Body2D, Character2D, Shape2D, Hit2D, Contact2D, Vec2, ElementActor,
    Box2DOptions, CircleOptions, Capsule2DOptions, PolygonOptions, OutlineOptions, Character2DOptions,
    Place2D, Places2D, Motions2D, ClearSpot2DOptions, Slide2DOptions, Slid2D, Sight2DOptions, Sight2D, Filter2D,
} from "./physics2d/world"

// 3D physics: colliders, bodies, a character, queries, events and rewind, in
// metres with y up like the scene. The engine (Rapier, as WebAssembly) is
// loaded the first time a cart makes a world, and never named here.
export { useWorld } from "./physics3d/use-world"
export { createWorld, shape, WORLD_DEFAULTS } from "./physics3d/world"
export type {
    World, WorldOptions, Body, Character, Car, CarOptions, CarWheel, Shape, Hit, Filter, Layer, BodyContact,
    BoxOptions, SphereOptions, CapsuleOptions, CylinderOptions, CharacterOptions, MeshOptions, MeshSource, HeightfieldOptions, Place, Places, Motions,
    BoxShapeOptions, SphereShapeOptions, CapsuleShapeOptions, CylinderShapeOptions, ClearSpotOptions, SlideOptions, Slid, SightOptions, Sight,
} from "./physics3d/world"
export type { Nav, NavOptions } from "./nav/nav"
export type { TiledNav, TiledNavOptions, KeptTiles, NavReach, NavBox, NavMark, NavMarkOptions, PathOptions } from "./nav/tiled"

// 3D models behind the cart's UI.
export { loadModel, loadModelPack, setLoadBudget, useModel, useScene, createScene, SCENE_DEFAULTS } from "./models"
export type { GpuParticles, GpuParticlesOptions } from "./gpu-particles"
export type {
    Model, Actor, ActorLight, Scene, SceneOptions, SpawnOptions, PointLight, PointLightOptions, Vec3,
    Rotation, DissolveOptions, CameraOptions, SunOptions, AmbientOptions, AmbientOcclusion, FogOptions, SkyOptions, Reflections,
    MeshData, MeshModelOptions, MeshDrawOptions, MeshUpdate, MeshModel, MeshNormalMap, MeshFrames, Waterline, MeshSplat, MeshSplatLayer, Tiling, Numbers, Scatter, ScatterCopy, SceneTexture, SceneDepth,
    Bake, BakeOptions, BakeResult,
} from "./models"

// Gestures over `input`, so a game does not rewrite the same state machine.
export { useSwipe, SWIPE_THRESHOLD } from "./gesture"
export type { SwipeDirection, SwipeOptions } from "./gesture"

// Thumb controls for phones: sticks under a thumb, pads that stay put.
export { useStick, usePad, Stick, Pad } from "./stick"
export type { StickState, PadState, StickOptions } from "./stick"

// Cameras a cart drags: around a point, and behind an actor.
export { useOrbit, useFollowCamera } from "./camera"
export type { Orbit, OrbitOptions, FollowCamera, FollowOptions, FollowTarget, CameraBind, GroundHeight, CameraRoom } from "./camera"

// math

export { Mathf } from "./mathf"
export { exact } from "./exact"
export { Vector2 } from "./vec"
export type { Vec2Like } from "./vec"
export { Color } from "./color"
export { random } from "./random"
export type { Rng, Random, Noise, NoiseOptions } from "./random"

// a game's own files

export { assetUrl, assetInfo, assetNames, assetShipped, setAssetMap, loadTexture, useTexture, loadFont, useFont, useFlipbook, loadSheet } from "./asset"
export { preload, unload } from "./preload"
/**
 * Highlighted code, for any game that wants to show its own source.
 *
 * In the runtime rather than in a game because every game that shows code
 * wants this and none of them should write a tokenizer.
 */
export { Code } from "./code-view"
export { tokenize, tokenizeLine, CODE_THEME } from "./code"
export type { Token, TokenKind, CodeTheme } from "./code"
export type { CodeProps } from "./code-view"
export type { UvRect, AssetEntry } from "./asset"
export type { ModelPackOptions } from "./models"

/**
 * The texture pipeline: build and process images on the GPU.
 *
 *     import { fx } from "oj"
 *     const canvas = fx.canvas(512, 512)
 *     const flame = fx.useAnimation(canvas, (seconds) => ...)
 *
 * A namespace rather than loose exports, because fx has a useTexture of its own
 * and oj already exports one that loads a file. Two hooks with one name, doing
 * unrelated things, is worse than one extra word at the call site.
 *
 * Everything in here is fragment blits, so it works in the browser. The compute
 * shader path it deliberately avoids does not exist on WebGL at all.
 */
export * as fx from "onejs-unity/fx"

/**
 * Magerie's texture nodes as code: `tex.canvas(512, { tile: true })`, then
 * chains such as `noise("perlin", 7).warp(d, 18).blur(2)`, and `.texture()`
 * for `scene.mesh`. A namespace, so its node names (`blend`, `tile`, `noise`)
 * do not take loose names a game wants for itself.
 */
export { tex, TexImage } from "./tex"
export type {
    TexFunctions, NoiseOptions as TexNoiseOptions, LevelsOptions, GradientStop, GradientMapOptions, TileOptions,
    EdgesOptions, CanvasOptions, BlendMode as TexBlendMode, NoiseType, Edges as TexEdges, TextureOptions as TexTextureOptions,
} from "./tex"

/**
 * Write your own per pixel program, in TypeScript.
 *
 *     import { sl, compile, ShaderProgram } from "oj"
 *
 *     const plasma = compile(sl.program(({ uv, time }) => {
 *         const q = uv.mul(8).add(time.mul(0.4))
 *         const v = sl.sin(q.x).add(sl.sin(q.y))
 *         return sl.ramp(v.mul(0.25).add(0.5), ["#000018", "#0080ff", "#ffffff"])
 *     }))
 *
 *     <ShaderProgram program={plasma} style={{ width: 200, height: 200 }} />
 *
 * `fx` composes effects from a fixed menu of operations; this lets you write the
 * operation. It is the difference between choosing a dish and cooking one.
 *
 * A namespace for the same reason `fx` is one: `sl.program`, `sl.sin` and
 * `sl.texture` are all names that would be far too general loose in `oj`.
 *
 * Compiled wherever it runs. On this site the browser compiles the program on
 * Unity's own device, as WGSL or GLSL; eject the game and the same program
 * becomes HLSL that Unity compiles, with no edit to your source.
 */
// `sl` is already a namespace inside onejs-unity/sl, so re-export the binding
// rather than star-exporting the module. `export * as sl` would have nested it
// one level deeper and given every author `sl.sl.program`, which type checks
// against `any` and fails at the first call.
export { sl, compile } from "onejs-unity/sl"
export type { Program } from "onejs-unity/sl"
// What compile returns and a `.sl` import resolves to, so a game can name it.
export type { CompiledProgram } from "onejs-react"

// the site behind the game

export { scores, useLeaderboard } from "./scores"
export type { ScoreEntry, ScoreWindow, TopOptions, SubmitOptions, Leaderboard } from "./scores"

export { useRoom, validRoomName } from "./room"
export type { Room, RoomOptions, RoomMessage } from "./room"

export { isOnline, worldUrl } from "./play"

// Sharing a link and copying text, called in the frame of a press (share.ts).
export { share, copy } from "./share"
export type { ShareData, ShareOptions, ShareResult, CopyResult } from "./share"

// What a cart made once, kept across loads: per cart, per build by default, under a cap (store.ts).
export { store } from "./store"
export type { CartStore, StoreView } from "./store"

export { Link } from "./link"
export type { LinkProps } from "./link"

// the editor

// A value beside the line that made it, drawn in the OJPlay editor (show.ts).
export { show } from "./show"

// What happens in a cart, timed, for a tool recording the playtest (record.ts).
export { record } from "./record"
export type { RecordEvent, RecordHit, RecordPick, RecordPathHit, RecordPathPick, RecordShape, RecordMoment, RecordContext, RecordContextOptions } from "./record"

// The file the editor has open, so a cart can render what the learner reads (editor-file.ts).
export { useEditorFile } from "./editor-file"

// components

export {
    View,
    Text,
    Label,
    Button,
    TextField,
    Toggle,
    Slider,
    ScrollView,
    ListView,
    TreeView,
    FrostedGlass,
    clearImageCache,
} from "onejs-react"
// Image takes a cart's file by name, like every other loader in oj.
export { Image } from "./image"

// rendering

export { createPortal, flushSync, batchedUpdates } from "onejs-react"

// Hands an object of the cart's own from the running code to the code that replaces it.
export { useKept } from "onejs-react"
export { Portal } from "onejs-react"
export type { PortalProps } from "onejs-react"
export { ErrorBoundary, formatError } from "onejs-react"
export type { ErrorBoundaryProps } from "onejs-react"

// responsive

export {
    ScreenProvider,
    useBreakpoint,
    useScreenSize,
    useResponsive,
    useMediaQuery,
    BREAKPOINTS,
} from "onejs-react"
export type { ScreenContextValue, ScreenProviderProps, BreakpointName } from "onejs-react"

// drawing (the Painter only; the raw Painter2D path needs CS.*)

export { Painter, drawing, useDrawing } from "onejs-react"

// particles

export { createParticles, useParticles } from "onejs-react"
export type {
    ParticlesConfig,
    EmitterConfig,
    EmitterShape,
    ParticlesHandle,
    EmitterHandle,
    BurstOptions,
    ParticleRange,
    ParticleColor,
    AttractConfig,
    AttractEase,
    EdgeMode,
    SheetConfig,
} from "onejs-react"

// shader effects

export { ShaderEffect, ShaderProgram, TextureFX, Flame, TextureFXBuilder, buildTextureFX, MAX_TEXTUREFX_LAYERS } from "onejs-react"
// A pass: one program drawn into a texture each frame for another to read.
export { usePass, Pass } from "onejs-react"
export type {
    FlameProps,
    TextureFXProps,
    ShaderEffectProps,
    ShaderProgramProps,
    PassOptions,
    TextureFXBuild,
    LayerHandle,
    TextureFXNoise,
    TextureFXBlend,
    TextureFXStop,
    TextureFXStops,
    ShapeOptions,
    ShapeKind,
} from "onejs-react"

// types

export type {
    Texture,
    Font,
    ViewStyle,
    PointerEventData,
    WheelEventData,
    KeyEventData,
    ChangeEventData,
    FocusEventData,
    GeometryEventData,
    NavigationEventData,
    NavigationDirection,
    PointerEventHandler,
    WheelEventHandler,
    KeyEventHandler,
    ChangeEventHandler,
    FocusEventHandler,
    GeometryEventHandler,
    NavigationEventHandler,
    BaseProps,
    ViewProps,
    TextProps,
    LabelProps,
    ButtonProps,
    TextFieldProps,
    ToggleProps,
    SliderProps,
    ScrollViewProps,
    ImageProps,
    ListViewProps,
    TreeViewProps,
    TreeViewItem,
    FrostedGlassProps,
    RenderContainer,
    VisualElement,
    TextElement,
    LabelElement,
    ButtonElement,
    TextFieldElement,
    ToggleElement,
    SliderElement,
    ScrollViewElement,
    ImageElement,
    FrostedGlassElement,
} from "onejs-react"
