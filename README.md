# ojplay

OJPlay from the terminal, and the container runtime its carts run on.
Published to npm as `ojplay` (until 1 Oct 2026, `onejs-play`, which stays frozen
at 0.8.9 for the OneJS projects that pin it; this repository keeps that name).
Installed once, `npm install -g ojplay`, it is a command: `ojplay add @handle/name`.
Games import the runtime as `oj` through an esbuild alias. The npm name `oj`
was already taken, and the alias is the same mechanism OneJS already uses to
dedupe React, so it ships in the scaffolded esbuild config and survives eject.

## The design rule

**oj is a strict subset of OneJS, never a variant.** Everything here also works
in a normal Unity OneJS project, so ejecting a game is: copy the file into a
scene folder, `npm i`, build. Zero diff.

Every proposed feature answers one question: does this also work in a real OneJS
project? If not, it is cut, or it degrades to a documented no-op after eject.

The OJPlay editor can restore compatible React gameplay state during live edits. The resources from `useScene` and `useModel` are created by the new mount.

## What is here

| Module | Contents |
|---|---|
| `index.ts` | The game-facing surface, aliased to `oj` |
| `link.tsx` | `Link` opens an OJPlay cart. With only `file`, it opens a source file in the current editor when the host supports it. |
| `mount.ts` | `mount()`, `useStage()` and `useLateFrame()`, the late phase of the frame clock |
| `frame.ts` | `useFrame`, the per-frame clock a game runs on |
| `gesture.ts` | `useSwipe`, read off `input` once per frame |
| `stick.tsx` | `useStick`, `usePad`, `<Stick>`, `<Pad>`: thumb controls for phones, read off `input.touches` |
| `cart-sheets.ts` | A cart's style sheets, named apart from the container's own (onejs-ui's) and the only ones cleared after it |
| `gamepad.ts` | The page's gamepads, asked for once a frame and answered as Unity's `InputBridge` does: no holes in the list, up is +y, Unity's stick dead zone, rumble. `input.ts` reads it |
| `camera.ts` | `useOrbit` and `useFollowCamera`: a drag read off `input` inside a bound View at `degreesPerPixel` (0.3), written to the scene's camera in the late phase, once a change. The follow camera's `turnWith` turns it as its target turns, `behind: "moving"` settles it only while the target walks, and both hooks' `yaw`, `pitch` and `distance` are writable. From 1.6 the follow camera has WoW's feel by default: a drag dead zone, an eased wheel notch, `clearance` swept the whole way back from what it looks at (a slope it is easing in from may be grazed for a moment, never passed through), a `ground` height function for streamed worlds, a `room` function for a cart whose walls are its own, the ground on its own timing and a zoom debt (the file's header has the numbers) |
| `stage.ts` | The stage (the window, in logical pixels) and Unity screen space into it |
| `asset.ts` | `assetUrl`, `assetInfo`, `setAssetMap`, `loadTexture`, `useTexture`, `loadFont`, `useFont`, `useFlipbook`, `loadSheet`: a game's own files |
| `preload.ts` | `preload`: a game's files loaded ahead of first use, with progress in bytes; `unload`: the pictures, models, model packs and fonts it no longer needs, freed |
| `audio.ts` | onejs-unity's `audio`, with `load` taking a bare file name, and `useSound` |
| `scores.ts` | `scores` and `useLeaderboard` |
| `store.ts` | `store`: what a cart made once, kept across loads (strings and bytes); per cart and per runtime version, this build's keys by default and `store.acrossBuilds` for keys that name their content; least recently used dropped past its cap; never throws, a failing storage reads as empty, so a cart must always be able to make again what it stored |
| `kept.ts` | Storage across loads behind `store` and `.texture()`'s pictures: IndexedDB on the web, files under `persistentDataPath` in a player (bytes cross to C# as base64), each namespace with its own index and cap so one never evicts the other |
| `room.ts` | `useRoom`: other people, over a relay |
| `wire.ts` | What each relay message does to a room's state (peers, host), kept testable apart from the socket |
| `physics/` | What 2D and 3D share: `core.ts` is the one world, body, character and shape implementation behind both, generic over a dimension adapter; `sight.ts` is `visibility`'s geometry across one plane; `use-stepped.ts` steps a world on the frame clock |
| `light/` | Baked light's plain parts, no engine (PlaySite docs/lightmapping.md): `record.ts` is what a saved light was baked for (its static actors, sun, ambient and `scene.bake`'s four options), its fingerprint, the layout it was baked at and the first difference in the console line's words; `png.ts` reads and writes that record in the file's `tEXt` chunk; `sha256.ts` hashes a model where the build's file map does not, by the browser's digest, else OneJS's C# (`ModelBridge.Sha256`, and `FileSha256` for a file on disk), and only last in JS, which takes half a millisecond a kilobyte under QuickJS; `probes.ts` places the probe grid (OneJS's ModelBridge blends it for a moving actor); `host.ts` hands a host a light file baked here, with its console line, and each named bake's start and end (`setLightHost`, on `ojplay/container`), and bakes a named file again in the scene running now when the host asks (`bakeAgain`, the Play editor's Bake again); `atlas.ts` packs each static actor's rectangle, lowering the detail to fit, and lays each model out once at its smallest actor's density; `unwrap.ts` cuts a model into xatlas charts and packs them at that density, giving the second UV set and each output vertex's source vertex; `bake.ts` is `scene.bake`'s half of a bake: it checks and defaults its options (`bakeOptions`), reads each static model's triangles from ModelBridge, unwraps and lays them out (a named bake in its record's order), hands back each model's unwrap, and then starts the bake or shows a saved light file whose record and layout match; `scene-bake.ts` is the folder's one entry, `scene.bake` and `scene.clearLight` for a scene given its static items, sun, ambient and bridge: it refuses a name that is not a cart path ending in `.light.png`, reads a preloaded file's bytes, steps the bake each frame and resolves `done` to how it ended (`loaded`, `baked`, `failed`, `stopped`); `budget.ts` is how many tiles a frame the bake loop sends, grown while frames keep the game's interval, and held to a few while the bake traces probes, whose cost the interval does not show |
| `physics2d/` | `useWorld2D`, `createWorld2D`, `shape2D`: 2D physics over Rapier 2D, in stage pixels, y down. `world.ts` is the API, `elements.ts` moves the elements bodies carry (one `ElementPlacer` crossing per step) |
| `physics3d/` | `useWorld`, `createWorld`, `shape`: 3D physics over Rapier. `world.ts` is the API, `car.ts` is `world.car` over Rapier's ray-cast vehicle, `rapier.vendor.js` the generated glue, `gltf.ts` a .glb's triangles for mesh colliders, `heightfield.ts` `world.heightfield`'s grid in Rapier's order and its triangles read back for nav and `visibility` |
| `nav/` | `world.nav()`: Recast navmeshes and Detour paths, built from a world's static bodies. `nav.ts` is the solo navmesh, built once, and `buildNavTile`, Recast's steps for one tile with an upright box's inside (a sphere's or capsule's bounding box) kept off the floor, which both navs build with; `tiled.ts` is `world.nav({ tile })`, tiles pinned to the origin that the world rebuilds within a frame budget whenever a static body is made, destroyed or moved, with `block`, `mark` and area costs. A tile is built again only when what it is built from (its bodies, each hashed once when read, and its marks) hashes differently from what it held, built or found empty, so `exportTiles` and `world.nav({ tile, kept })` carry a server's navmesh across a restart: each kept tile is taken in as built and kept while the world still matches it (`__tests__/tiled-kept.test.ts`). Both answer `path`, `nearest` and `polygons`, and agree on what is floor. Their queries have Detour write into wasm objects made once with the nav (`NavScratch`) and freed by its `dispose`, where recast-navigation's wrappers make and free them every call; each answer is copied out first (`__tests__/reuse.test.ts`), and `scripts/nav-bench.mjs` times a call of each over PrimoEden's ground. A tiled nav also answers `reach(from)`, the floor a walk from `from` gets to (a flood along the nav's links on the query sized by `navNodes`, which throws rather than give a smaller floor), found again after the nav changes, with `on` and `nearest` measured round the point rather than by Detour's search box (`__tests__/reach.test.ts`). `__tests__/world-scale.test.ts` prints PrimoEden's 3 by 3 chunk numbers |
| `wasm.ts` | Where a WebAssembly engine comes from on each host: OneJS's native link, a module handed over, or StreamingAssets |
| `node.ts` | `ojplay/node`: hands every engine to Node, for a cart's own tests (`setupFiles: ["ojplay/node"]`) |
| `mathf.ts` | `Mathf`, Unity-shaped, implemented in JS |
| `exact.ts` | `exact`: `sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2`, `hypot`, `exp`, `log` and `pow` with the same last digit in every browser and in QuickJS, for a cart that has to go the same way twice (a replay, a ghost, a run checked against its moves). JavaScript leaves the rounding of `Math.sin`, `Math.exp` and `**` to the engine; these use only what every engine rounds alike |
| `vec.ts` | `Vector2`. No `Vector3`: a 3D position is a plain `[x, y, z]` |
| `memory.ts` | `memoryCounts`: the meshes, pictures, materials, buffers and held objects alive now with their bytes, and the heaps, from OneJS's `LiveObjects` in one call. Count, enter a level, leave it, and count again |
| `models.ts` | `useScene`, `useModel`, `scene.mesh`, `scene.scatter`, `scene.wind`, `scene.texture`, `scene.depth`, `scene.sky`, `scene.bake`: `.glb` models, models made from arrays (with a tiled `texture`, or a `splat` of up to four textures by weights a vertex, any of them given as `{ picture, triplanar }` to be projected from the sides every so many metres rather than read at the uvs, each fingerprinted into a baked light by its pictures' names and hashes, `textureIdentity` in `asset.ts`) and scattered copies behind the panel, with a sun, shadows, lights and a sky (which glossy surfaces reflect once `scene.reflections` is `"sky"`, through `SetSkyReflect`), and the scene, and its distances, as textures a program reads. `scene.bake` bakes what is spawned `static`, every static body's actor (the world tells the scene, through `physics3d/actors.ts`) and every scattered copy, through `light/scene-bake.ts`; `scene.bake(name)` loads that light file when it was baked for the scene, and otherwise bakes, says why on the console and hands the host the file; `scene.bake(name, { bounces, samples, occlusion, detail })` and `scene.bake({ ... })` bake with options, each in the record |
| `tex/` | `tex`: Magerie's texture nodes as code (PlaySite docs/proposals/procedural-textures.md). `nodes.ts` is the node table, each node once with Magerie's name, call shape, defaults and kernel, from which both spellings come (`blur(img, 6)` and `img.blur(6)`), and `tex.canvas` sizes the generators; `kernels.ts` is each node's maths in the shader language, in Magerie's coordinates (pixel (0, 0) top left, y down), ported from Magerie's own kernels and held to its goldens; `graph.ts` is a node as a value whose id hashes its op, size, parameters and inputs, so equal recipes draw once; `engine.ts` plans a graph into passes, fusing pointwise runs, rounds every 8-bit node as Magerie's RGBA8 store would (half and 32-bit nodes kept as drawn, a 32-bit one in a float pass read only by fetches), and draws them; `scope.ts` is what a kernel sees of its pass; `scatter.ts` is Scatter's placements, worked out on the CPU from Magerie's draws and packed into the table its kernel reads (a picture of copies, unlike `scene.scatter`'s instanced meshes); `upload.ts` uploads a table or `tex.pixels` bytes; `cache.ts` keeps what `.texture()` bakes across loads, keyed by the root's id and `TEX_KERNELS` (bump it when a kernel's pixels move), in IndexedDB on the web or files under `persistentDataPath`, least recently used past 64 MB dropped, off for a host without OneJS's `KeptTexture.Upload`. `tex.image` takes a texture (`loadTexture`'s, `model.texture`) as a picture: a `texture` source read unrounded, then `fromTexture`, which encodes an sRGB one back from linear light and premultiplies, one source node for one texture object. `.texture()` bakes into a kept texture a mesh takes, or reads it back from that cache (`{ cache: false }` skips it, `tex.cache.clear()` empties it); `.pixels()` reads the stored bytes back, `{ float: true }` as floats `tex-nodes.json` is the node table as data for Magerie's OJPlay emitter (every op, its images, kind, positional parameters, options with defaults, and outputs), written from `SPECS` by `manifest.ts` through `npm run tex-nodes`; its test fails when it is stale A node with several outputs from the start returns a record (`scatter`, `tileGrid`); one already published as a plain image that gains outputs later keeps returning the image, which carries `.image` (itself) and each new output by name (`imageFirst` in its spec), so published code keeps running, and a new output never takes the name of an image method |
| `tex-parity/` | Not shipped: the instrument holding `tex` to Magerie. `run.mjs` builds `cart/` and draws every case in headless Chrome in a real container (`--software` for SwiftShader), fused and unfused, and compares each with Magerie's golden; `goldens/` is Magerie's baselines (`SOURCE.md` says from where), `goldens/sdf` among them holding sdfShape's signed distance to one half-float step and `goldens/past-slider` Levels, Threshold and Transform past their sliders; `--chain` and `--isolate all` check a whole board node by node from a Magerie dump, each node fed Magerie's own inputs (a float32 one as floats, through `tex.pixels` with a Float32Array), `--set <name>` a set of Magerie's exported textures against their PNGs (`--buildings` is `--set buildings`; `leaves` and `atlas` also check the alpha cutout's edge, and a texture may carry its own Look), `--tex-src` draws this checkout's `src/tex` on a built container (no container build), `--sabotage` proves a broken kernel fails, `--plant warp` and `--plant sdf` that one node a little wrong fails the cases bounded by it, `--ground` the grain step, `--negative` that a wrong golden fails |
| `color.ts` | `Color`, parsing through onejs-react's `toRGBA` |
| `transform.ts` | onejs-react's `Transform2D`, with `point()` returning oj's `Vector2` |
| `random.ts` | `random`: a shared generator, and called with a seed, a seeded one; `rng.noise()`, a smooth field from onejs-unity's simplex seeded without drawing from the generator |
| `theme.ts` | The default look of the controls the runtime provides |
| `code.ts`, `code-view.tsx` | `tokenize` and `<Code>`: TypeScript highlighting for a game that shows source |
| `show.ts` | `show`: a value, a table or a graph beside the line that made it, in the OJPlay editor; a log line on change anywhere else |
| `record.ts` | `record(kind, fields)`, `record.pick` and `record.pickPath`: what happens in a cart, timed by its clock, what is under a point, and what a stroke went round (each thing's share of the ring; without a pickPath, the point pick sampled on a grid inside it), for a tool recording a playtest beside the player's voice. The sandbox document defines the receiver while a recorder listens (PlaySite `routes/sandbox.ts`); with none, a call returns at once, in Unity too |
| `container.ts` | The host-facing surface, `ojplay/container` |
| `runtime.ts` | Container-side: builds the `oj` object a game receives, and runs each frame in three phases: the frame (`useFrame`), the step (worlds), late (cameras). Given `pendingCompiles`, it holds every phase behind the cart's first screen until its programs have drawn once, at most `FIRST_DRAW_CAP` (2 s), then starts with a 1/60 frame |
| `play.ts` | Container-side: where the site is, and the token proving a real session. `worldUrl()` is the cart's world socket with that token (null with no site, no token, or no `world` in the context, which a container before 1.9 does not copy) |
| `sandbox.ts` | Container-side: keeps a game bundle off the runtime's globals |
| `input.ts` | Container-side: the input backend onejs-unity reads through, with the pointer lock's state (asked in a press's frame, else on the next press) |
| `adapter.ts` | Container-side: browser events into that backend, the canvas's pointer lock (movement as delta while locked), and Unity's mouse moved to a press it saw no move to, since Unity presses UI Toolkit where the mouse last moved |
| `press-order.ts` | Container-side: holds the mouse moves and the release behind a press until Unity's frame has read the press, since Unity reads the mouse once a frame and pressed where the move ended |
| `beside.ts` | Container-side: new code taking over from a running cart in a second document. What the old cart leaves, the frames and input it hands on, and when the new one has caught up |
| `standalone.ts` | Starting a runtime outside a container, which is what eject needs |
| `hostinput.ts` | Outside a container: the real InputBridge with pointer reads converted to stage pixels; the lock is Unity's Cursor, through onejs-unity |

Beside `src/`, two folders that are not the runtime:

| Folder | Contents |
|---|---|
| `build/` | `game.mjs`, the one builder every game is built with (the site on publish and on Run, `ojplay build`, the shipped-games script), and `externals.json`, the modules the container provides. A cart's `.module.uss` is named, and its classes hashed, by its whole path in the cart. The esbuild instance is a parameter, wasm in the Worker and native here. `show-sites.mjs` tags each call to oj's `show` with its line, for the site's builds only. |
| `cli/` | The `oj` command line, the package's `bin`. |
| `host/` | `boot.mjs`, the script that boots the container and hands it a game, inlined by the site's sandbox document and by the page `ojplay run` serves. One copy of the contract with `__ojPlay.load`; the two documents differ only in where the runtime is, how the bundle arrives and whom they tell. `beside.mjs` is the page that holds a running cart and a second container for its new code, with the bar over them, and what each of the two frames runs; the site's editor and `ojplay run --watch` both serve it. The second frame makes the running cart's shaders and pipelines ahead of time (`prepare`, the container's `__ojPrewarm`), and the page plays the bar and the change once unseen as soon as it can: the browser makes pipelines of its own for both, and either would stop the picture at the first change. |

Everything above the `container.ts` line is reachable from a game. Everything
below it is the host's, and a game bundle cannot see it: `oj` is the package
root and `ojplay/container` is a separate entry point.

Value types are pure JavaScript, never bridged. That is faster than the real
thing (no reflection crossing, no handle-table entry) and it keeps the container
decoupled from Unity's API surface.

## Unity parity is verified, not assumed

`Mathf`, `Vector2` and `Color` were checked against the decompiled UnityEngine
assemblies for 6000.5.2f1 via `unity_reflection_decompile`, not written from
memory. That caught two real bugs that looked right and tested green:

- `Vector2.Angle` guards the product of squared magnitudes against `1e-30`
  **before** the square root. Guarding the root against `kEpsilon` instead is
  ten orders of magnitude too strict and returns 0 for two perfectly ordinary
  vectors of magnitude `1e-3`.
- `normalized` is written `!(m > kEpsilon)`, not `m <= kEpsilon`, which also
  sends NaN to zero rather than dividing by it and seeding NaN into every
  coordinate downstream.

Re-verify with the same tool when bumping Unity versions.

## The stage

The stage is the window, in logical pixels, and `useStage()` returns its
`{ width, height }`, re-rendering when it changes. There is no fixed logical
size and no fit: UI Toolkit is the renderer, so a game lays itself out against
the window and reflows, the way a page does. An `oj.json` `stage` block is no
longer read.

A game that wants a fixed board builds one in its own code: a fixed-size View
with `scale` set to fit the window, centred.

```tsx
const W = 960, H = 540

function useBoard() {
    const { width, height } = useStage()
    const scale = Math.min(width / W, height / H)
    const left = (width - W * scale) / 2, top = (height - H * scale) / 2
    return {
        scale,
        style: { position: "absolute", left: (width - W) / 2, top: (height - H) / 2, width: W, height: H, scale } as const,
        toBoard: (p: { x: number; y: number }) => ({ x: (p.x - left) / scale, y: (p.y - top) / scale }),
    }
}
```

UI Toolkit picks through the scale, so handlers on elements inside the board
need nothing. Anything reported in window pixels (`e.x`, `input.mouse.position`,
touch positions) goes through `toBoard`; `localX` and deltas divide by `scale`.
Measured in the real container at four window sizes, scales 0.41 to 1.33, with
every click landing in the right cell.

Logical pixels are CSS pixels: the container scales the panel by
devicePixelRatio, and nothing else. Fullscreen changes how many pixels there
are. The host page owns the Fullscreen API call so the user gesture and the
Permissions Policy stay on its side of the iframe boundary.

## Input

There is no `oj.input`. Games call **onejs-unity's `input`**, the same API a
normal OneJS project uses, so game code reads identically here and after eject.

```tsx
import { input } from "oj"

if (input.keyboard.wasKeyPressed("Space")) jump()
const p = input.mouse.position     // stage pixels, as a pointer event reports them
```

That module normally reads UnityEngine's InputBridge through `CS`, which the
container shadows. So `createContainerInput()` in `ojplay/container`
supplies the same methods from browser events, and the host installs it with
onejs-unity's `setInputBackend`. One API, one implementation, a swappable
source. Writing a second input API here would have been the maintenance
nightmare in miniature.

**Pointer events and `input` report the same numbers.**

| | Reports |
|---|---|
| `input.mouse.position`, `input.touches[n].position` | stage pixels |
| `onPointerDown` and friends: `x`, `y` | stage pixels |
| `onPointerDown` and friends: `localX`, `localY` | relative to the element the handler is on |

`localX` and `localY` are what a handler hit testing against its own box
wants; they come off the synthetic event's prototype in the OneJS bootstrap and
read `worldBound` on first use, so a handler that never asks pays nothing.
Before they existed, a handler typed as `any` accepted `localX` happily and got
`undefined`: Patience shipped with every card unclickable because of exactly
that. Its `ChangeEventData` sibling carries `value`, not `newValue`, which
broke every slider in Particle Lab the same way.

**A press on a button is not a game input.** `input.mouse.overUI` and
`touch.overUI` say whether a press began on UI that answers it: an element
with a click, pointer or change handler under the point, or above it in the
tree. The container asks the panel once per press (`src/over-ui.ts`, through
OneJS's `__eventAPI.listens`), so a stage-sized View around the HUD, which
answers nothing, does not count. A game that fires on `leftButton` checks
`!input.mouse.overUI`, and `useStick` and `usePad` leave a thumb that came down
on UI alone. Gunyard's Invite button fired the gun before this, and the cart
tested the button's rectangle twice to stop it. An element with the class
`oj-world` is the game's: a stage-sized View with a drag handler of its own
would otherwise make every press UI and leave a stick beside it dead, so the
walk passes over it, and the first press such a View answers unmarked says so
once.

Reading through `input` also gets touch for free, since the same code sees
`input.touches`. A swipe is `useSwipe(onSwipe)` from `gesture.ts`: it follows
one finger or a mouse drag through `input`, fires once per gesture past a
threshold, and ignores the mouse while a finger is down, because the container
reports a touch as the mouse too and listening to both fires everything twice.
Twos Company carried that state machine itself before it moved here.

**Hooks read the latest render.** `useFrame` and `fx.useAnimation` call
the callback from the most recent render on every frame, so a callback can
read state and props directly and the dependency list only says when to
resubscribe or restart the clock. The first version froze the first render's
closure for the life of the component, and every game with a slider ended up
mirroring its state into a ref to get around it.

**One frame clock.** `useFrame` is onejs-react's, so a cart and a OneJS app
share the hook. `createRuntime` installs the runtime as its clock with
`setFrameClock`, and `dispose` puts the default back, so frames stop when the
container stops calling `beginFrame` and a callback sees this frame's input
edges. `useDrawing(ref, draw, "frame")` repaints on the same clock.

**Breakpoints describe the stage.** `mount()` wraps the game in a
`ScreenProvider` sized from the stage, so `useBreakpoint` and friends work in a
game with no setup.

### A pointer used to be wrong after an eject

**Fixed. Kept here because the shape of the bug is the useful part.**

`createRuntime` installs the container's input backend, because that is what the
container needs, and `startStandalone` calls `createRuntime`. So an ejected game
got that backend with nothing feeding it: no adapter pushes browser events into
it in a Unity project, and there are no browser events to push. Every key read
as up, the mouse sat at the origin, no touch ever arrived. Not a wrong answer,
an answer that never changed. `standalone.ts` documented the opposite, which was
its intent and not its behaviour.

Installing nothing would have been half a fix. onejs-unity then falls through to
the real `InputBridge`, so input works, and reports Unity screen space:
**physical pixels, origin at the bottom left, y counting up**, against a game
laid out in logical pixels from the top left with y counting down. Two
differences at once, and the flipped axis reads as a haunting rather than a bug.

So `hostinput.ts` wraps the real bridge rather than replacing it. Keyboard,
gamepad and haptics pass straight through, because they were never in a
coordinate space; the pointer methods convert through `screenToStage`, and only
those. A delta converts separately from a position: a delta has no origin, and
running one through the position path adds the viewport height to every vertical
movement, which still looks like it works until something crosses the middle of
the screen.

The arithmetic is unit tested and does not need Unity. What still does is that
the bridge is reachable at all, which is the one thing those tests cannot prove.

**A project without the Input System has no bridge.** OneJS compiles
`InputBridge` only when the package is installed and its backend is on, and the
CS proxy answers `CS.OneJS.Input.InputBridge` either way, so the first read on a
missing one failed with `Type not found` on every frame. `bridgeFrom` asks
`System.Type.GetType` instead, which answers null without logging, and the game
then gets `IDLE_INPUT` (nothing pressed, pointer at the origin) and one warning
saying how to turn input on. Checked in a Unity project both ways: no warning
with the Input System, one warning and no error without it.

**Input actions are not covered.** A backend is not consulted for them, so an
ejected game using an action reaches the real bridge directly. Correct for
everything except a position read out of an action, which will be in screen
space. Narrow, and written down rather than papered over.

## A game's own files

Until recently a game was text and nothing else: no sprite, no sound, no font.
Now it can ship them, and `assetUrl` is the one function that knows where they
went.

```tsx
import { Image, useTexture, useSound } from "oj"

const glow = useTexture("glow.png")   // in a component: a Unity texture, or null
const pop = useSound("pop.wav")       // a sound, or null; unloaded with the component
<Image src="logo.png" />              // Image takes the bare name too
```

A bare file name, resolved differently on each side of an eject: on the site to
`/assets/<name>` on the game's own origin, and in a Unity project to the
project's `assets/` folder in the editor or `StreamingAssets/onejs/assets/` in a
build. The container passes its origin in as `assetBase` when it creates the
runtime; with none set, OneJS's own project convention applies, which is exactly
what an ejected copy needs.

**By hash, on the site.** A bundle PlaySite builds carries its files by name,
as `[sha256, bytes]` (`buildGame`'s `assets`, injected as `oj:files` ahead of
the game's own code), and hands them to `setAssetMap`. A name in that map
resolves to `<assetBase>/<sha256>/<name>`, a URL that names its bytes, so it
is cached for good and served without a lookup, and a branch's cart, a version and a
rollback each load their own commit's files. `assetInfo(name)` says a file's
size for a loading bar. With a `store` (`buildGame`'s option, passed on to
`setAssetMap`), a mapped name loads `<store>/<sha256><ext>` instead: PlaySite's
content-addressed store, keyed by the hash and the name's lowercased extension,
which stays in the URL because Unity's loaders pick a decoder by it. A new host
empties the map; a name it lacks, a bundle built without one and a container
from before it all resolve as above (PlaySite `docs/refs-and-assets.md`).

**Loading ahead.** Every loader fetches on first use. `preload(names,
onProgress)` asks early, for what a game needs before it starts: pictures and
models into the caches the loaders share, anything else fetched once so the
browser holds it. A name ending in `/` is every file of the build under that
folder, and progress is in bytes from the file map, so the total is known
before the first byte.

```tsx
await preload(["models/ship.glb", "music/"], (got, total) => setBar(got / total))
```

**Fonts.** `loadFont(name)` resolves to a font from one of the cart's
`.ttf` or `.otf` files, and `useFont(name)` returns it, or null while it
loads, as `loadTexture` and `useTexture` do. Apply one with `fontFamily`,
which is inherited, so a font on a container reaches every Text inside it.
The container fetches the bytes and builds a dynamic font from them (OneJS
`Network.LoadFontFromUrl`), one per file however many ask, so `preload` and
`unload` take fonts as they take pictures. A family's name is not a font: no
font is installed by name, and `fontFamily: "Arial"` says so once and draws
in the default face. `cli/fixtures/font` is a cart with its own font.

```tsx
const title = useFont("fonts/Display.ttf")
<View style={{ fontFamily: title }}><Text text="Level 1" /></View>
```

**Loading first.** oj.json's `preload` lists files the cart needs before its
first frame. The builder reads it (`PRELOAD_FIELD` in `build/game.mjs`, the one
place the name is spelled), opens its folders against the files the build
ships (the site's map, or `assetNames` from the cart's folder when ojplay
builds), warns about an entry that names nothing, and hands the files to
`setAssetMap` as `startup`. `mount` then shows a plain bar until they have
loaded (`LoadFirst` in `src/mount.ts`), once per host, so a hot reload's
remount goes straight to the cart.

**Letting go.** `unload(names)` takes the same names and frees what the
loaders hold: a picture's texture is destroyed, and a model is freed through
OneJS's `ModelBridge.Unload`, which refuses while a copy of it is still in the
world (said once, as a warning). A host without `Unload` keeps the model until
its scene goes, as before. Sounds free themselves with their component.

A model pack goes whole or stays whole, through `ModelBridge.UnloadModelPack`:
it stays while a body or a scatter of any of its models is in the scene,
another model plays its clips, or another body wears one of its pictures. A
pack still loading is waited for, and stays if the game asks for it again
meanwhile. A freed model given to `scene.spawn`, `scene.scatter` or `clips`
throws, naming it. `unload` resolves to true when nothing it was given is held
any more, and to false when something stays, which the console names with the
reason. A folder finds private packs among the loaded ones, since the build's
file map does not list them.

```ts
for (const wolf of wolves) wolf.destroy()
const freed = await unload(["wolves.ojbundle"])
```

**Where the files go.** An asset's name is its path from the cart's root:
`pop.wav` beside `index.tsx`, or `sfx/pop.wav` in a folder of your own. Never in
a folder called `assets/`: `assetUrl` strips a leading `assets/` (the habit a
web developer arrives with), so the site stores such a file and never serves
it. Images are png or jpeg, and names are case-sensitive. `ojplay run` and `oj
test` serve `/assets/` by the same rule (`cli/assets.mjs`, a copy of the
site's `media.ts`), warn at start about any asset no request can reach, and
print why each refused request was refused. `fireworks` and `one-note` kept
their sounds in `assets/` and were silent locally and live until this (#3).

Explicit at the call site on purpose. Teaching every loader a hidden base would
mean a bare `"glow.png"` resolving through machinery a reader cannot see, and
two loaders that disagreed about it would be a bug with no visible cause.

`loadTexture`, `useTexture`, `useSound` and `audio.load` all take the bare
name. oj's `audio` (`audio.ts`) is onejs-unity's with `load` resolving a name
through `assetUrl`; a URL passes through untouched. `loadTexture` asks for a
texture with no copy of its pixels in memory, so C# cannot read one back
(`GetPixels`); `tex.image(texture)` reads it on the GPU. `useSound` unloads its
sound with the component, a sound that arrives after the unmount included.

**Two things had to be fixed in the runtime before any of this worked**, and
both were invisible from the outside:

- onejs-react's image loader had no URL bypass, so a full URL was mangled into
  `{streamingAssets}/onejs/assets/https://...` and never fetched. onejs-unity's
  own resolver has always had that check; the copy in the reconciler did not.
  **Not a WebGL bug**, though it was found here: `https://...` is not a rooted
  path on any platform, so the same mangling happened in the editor and in a
  desktop build. It only went unnoticed because nothing had loaded a remote
  image before.
- On WebGL, `QuickJSUIBridge.Tick()` is never called, because the browser drives
  the JS scheduler instead. Settling completed C# Tasks lived in `Tick()`, so on
  WebGL **every** Task-returning API stayed pending forever: `audio.load` and
  `<Image src="http...">` never resolved and never rejected, in every web build,
  with nothing logged. It is settled from `TickSystems()` now, which is the one
  thing Update does still call.

### Big files leave git

A file of an image, sound, font or model type that is 64 KB or more is stored
outside git (the site's `docs/refs-and-assets.md`, Part 2). The commit holds
Git LFS's three line pointer, and the bytes go to the site's store, named by
their SHA-256 and served by Cloudflare's cache. Nothing changes in the game:
it still asks for the file by its name.

`ojplay init`, `new` and `clone` set it up in the clone itself, never in a
committed file: `filter.oj.process` and `filter.oj.required` in `.git/config`,
one `filter=oj` line per stored type in `.git/info/attributes`, and a
`pre-push` hook. `cli/store.mjs` is all of it:

- `git add` runs the clean filter: a stored file becomes its pointer, and its
  bytes go to `~/.onejs-play/store/`. That happens only while `origin` is one
  of the site's remotes or not set yet (`ojplay new` before its first push).
  With any other `origin` (GitHub, Gitea, a path) every file is committed
  whole, as plain git would, since nothing there can take the bytes.
- `git push` runs the hook, which lists the pointers the push carries, asks the
  cart's LFS batch endpoint (`/c/<sid>.git/info/lfs`) which bytes the store
  lacks, sends those to the presigned URLs it answers with, and verifies each.
  A refusal (too big, over the account's allowance, taken down) stops the push
  with the site's sentence, so a pointer never lands without its bytes. A push
  to a remote that is not the site's is refused when the tip it pushes holds a
  pointer, naming each file: a remote added after files were stored, a pointer
  an older ojplay committed (onejs-play #11). Earlier commits are not checked,
  since only rewriting history would clear them.
- A checkout runs the smudge filter: the real file comes back from the cache,
  or from the store through the same endpoint, checked against its hash. One
  that cannot be had stays a pointer, with a line saying so, so an offline
  clone still checks out.

git runs one filter process per command, over its long-running filter
protocol, rather than one node per file. What git runs is never handed off to
the cart's own ojplay, which may predate it. A file committed whole before
init is still in git, and init names it. A file already committed keeps its
form, whole or a pointer, until its bytes change (`committedForm`), so an
ojplay with another line never shows an untouched file as modified. The line
was 1 MB up to 0.19.0. To move every file at once rather than as each changes,
from a clean working folder:

```bash
git rm -rq --cached . && git add . && git commit -m "Store files outside git"
```

What history already holds stays there; only what comes after is smaller.

Files move several at a time. A push asks about 300 files in one request and
sends eight at once, and past 20 files it says a line a request rather than one
a file. A checkout uses the filter protocol's `delay`: git hands over every
path first, so what the cache lacks is fetched together.

A clone made without the filter holds pointers where stored files were. A local
run answers 404 for one and names `ojplay init`, which fetches it: served as a
sound, a pointer once ended in Unity's own alert, which stops a page for good.
A headless run closes any dialog the page opens and fails on what it said.

A clone whose `origin` is not the site's and that already commits pointers
(init and the push both name them) turns them back into whole files with one
step, from the working folder's real bytes:

```bash
git add --renormalize . && git commit -m "Keep stored files whole"
```

A file whose working copy is itself still a pointer has no bytes on this
machine to commit, and stays named until its bytes come back (a checkout on
the machine that stored it).

The rule is the site's, copied, and PlaySite's
`src/store-rule-parity.test.ts` holds the two to the same answers.

## 3D models

A cart on a host with model pack support can load actor prefabs from a single
Unity AssetBundle (.ojbundle) with `loadModelPack(name, { sha256, ids })`.
Declare the SHA-256 of the exact pack file and the IDs of its
`models-v1/<id>` prefab addresses. The loader verifies the bytes before
asking Unity to open the pack and returns all requested models together.
Pass each returned model to `scene.spawn` as usual. A pack stays loaded for
the life of its scene, or until `unload` frees it (see "Letting go"). Give each ModelLit material its own linear
`_PaintMask` to use the actor's four `colors` channels on that material.

Set `actor.texture` to replace all base maps, or call
`actor.setTexture(picture, { material: "Head" })` to replace base maps on
materials with that exact authored name. Passing `null` restores the
authored picture for the affected materials. Pack textures keep their
imported format and mipmaps and are bound directly.

Address loose Texture2D assets as `textures-v1/<id>` in the bundle. Request
them with `textureIds` to receive a `textures` map alongside the models.

```ts
const { figure, textures } = await loadModelPack("models.ojbundle", {
    sha256, ids: ["figure"], textureIds: ["blue"],
})
const actor = scene.spawn(figure, { colors: ["#a03020"] })
actor.setTexture(textures.blue, { material: "Head" })
```

Each load of the same digest uses the same model and texture IDs. A
texture-only pack can use `ids: []`. The name `textures` is reserved in the
result when requesting loose pictures. `assetNames()` lists the files this
build ships, and `assetShipped(name)` can tell whether the pack is listed.

Keep private model packs out of cart Git and LFS. Upload the `.ojbundle`
as the request body to the private staging cart's owner-authenticated
`PUT /api/games/<sid>/assets/<name>` with its exact `Content-Length`. The
pack belongs to the cart's asset map, and the cart source carries its digest.

A game loads a `.glb` with `useModel`, gets a scene with `useScene`, and spawns
copies of the model into it. Every call is a handle into
`OneJS.Models.ModelBridge` (OneJS `Runtime/Models/`), which glTFast backs; the
game never touches a GameObject.

The rule for the API is that a game opts out, never in. A scene with no options
has a camera, a sun casting soft shadows, a hemisphere ambient, and models that
cast and receive shadows. `SCENE_DEFAULTS` is that list, and each option on
`useScene` and `spawn` turns one entry off or tunes it, named as three.js and
Unity name them. The user page is PlaySite's `docs/3d.md`.

A cart has one scene: a second `createScene` in the same runtime throws and
names the fix, while a scene left behind by an earlier runtime is disposed,
because the container tears a cart down before it disposes the runtime. Each
model file loads once per scene and is shared, frozen, by every spawn; a model
loaded for a scene that is gone refuses to spawn rather than spawn into the
next cart's world. Every actor's fade runs at its `speed`, and at 0 while
`scene.paused`, which is also what `ModelBridge.SetSpeed` applies to clips.

Three things that are not obvious from the code:

- **One shader in both hosts.** Every glTF material is built on OneJS's
  `ModelLit`, a URP PBR shader, by `ModelMaterialGenerator`. The site's
  container and a Unity project after `ojplay add` therefore draw the same
  pixels from the same file, which glTFast's own materials would not
  guarantee. The shader has a SubShader only where glTFast is installed, so a
  project without it builds nothing extra.
- **Play mode takes over, the preview does not.** In play mode and in players
  the bridge switches off the scene's screen cameras and suns and sets the
  ambient and fog, then restores all of it when the scene is disposed. In the
  edit-mode preview it only adds objects of its own and leaves the user's scene
  and `RenderSettings` alone, so the preview is lit by the scene's own sun.
- **A model made from arrays is still a model.** `scene.mesh` hands back what
  `spawn` takes, and `world.mesh` reads its last triangles through
  `arrayModels` (`physics3d/sources.ts`), not a file. The bridge checks the
  arrays in C#, where the loop is cheap on both engines, and answers what was
  wrong as text, which `scene.mesh` and `set` throw as an `[oj]` error. A typed
  array crosses as it is, so a `set` each frame copies nothing in JS. One that
  became a collider refuses `set`, since a collider is made once.
  A mesh's first vertices go through `SetMeshOnce`, after which OneJS holds
  them on the GPU alone, and `models.ts` keeps the one copy: in a browser JS
  arrays are outside the 2 GB heap that Unity's copies fill. The first `set`
  after sends whatever the cart left out from that copy, a bake sends the
  whole mesh again before it reads triangles (`SceneReads.readable`), and
  either way OneJS keeps its own from then on.
  `scene.mesh(data, { depthOnly: true })` asks `SetDepthOnly` before the
  first vertices, and throws where the host cannot (an older OneJS, or HDRP),
  since a depth-only fan drawn in colour would be seen.
- **A scatter has no actors.** `scene.scatter` sends every copy in one
  Float32Array, and the bridge draws them as instanced chunks with no
  GameObject, so copies cost a draw call a chunk rather than a GameObject
  each, and have nothing an actor has (collider, pick, animation). Five
  floats a copy go through `Scatter`, as every OneJS takes them; a list with
  a tilted or tinted copy, a `{ stride: 10 }` array, or a `from`, `to` or
  `fade` goes through `ScatterWith`, which an older host lacks and is told so.
  `bakeItems` reads a copy's pitch and roll at its stride; its tint is drawn
  over the bake, not into it.
- **Foliage is the mesh's look and the scene's wind.** `cutout`, `twoSided`
  and `sway` are each a bridge call between the splat or texture and the
  first `SetMesh` (sway adds a stream), refused before anything is made on a
  host without them. A mesh with sway sends `SetMesh` its eight-argument form.
  Sway in layers (`{ trunk, limb, leaf, phase, leafPhase }`) asks
  `SetMeshSwayLayers` in place of `SetMeshSway` and sends four numbers a
  vertex, 0 for a layer left out, the two phases sharing the fourth (the
  limb's in 256ths of a turn as its whole part, the card's as its fraction);
  a set must give the form the mesh was made with.
  `scene.wind` starts from `SCENE_DEFAULTS.wind` and is sent at the scene's
  start only where the host has `SetWind`, warning only a cart that asked; the
  wind's clock is the scene's own, sent each frame once a mesh sways and held
  while `paused`.
  `wrap`, `backLight`, `backLightFocus` and `backLightColor` are one
  `SetMeshLeafLight(id, wrap, backLight, focus, r, g, b)` among the looks,
  the colour as sRGB, sent only when wrap or backLight is above 0, and
  again on any of their setters; `edgeFade` is `SetMeshEdgeFade(id, start,
  end)`, sent only when given above `[0, 0]`. A splat is refused before
  anything is made, and so is a host without the call.
- **A splat can be painted from a picture.** `scene.splatPicture` is
  `CreateSplatPicture(size)` and `SetSplatPicture(id, weights, colors)`, an
  object of its own so several meshes can show one; `splat.picture` and
  `mesh.splatPicture` are `SetMeshSplatPicture(mesh, picture, channel x4,
  fadeFrom, fadeTo, seconds)`, channel -1 for a layer the vertices keep and
  picture 0 to take it off. At creation it shows at once, the setter's first
  fades in over 0.3 seconds. The bridge keeps the dots, so a picture outlives
  the cart's arrays, and takes a destroyed one off every mesh itself. A splat
  without one makes none of these calls. A host without them refuses
  `scene.splatPicture`, before anything is made. The bake reads the vertices'
  paint, not the picture's.
- **Joints turn on top of a clip.** `scene.turnJoints(turns)` is one
  `TurnJoints(array)` crossing as it is called, six floats a turn, and the
  bridge makes the turns after Unity's clips and before anything draws, for
  that frame. `scene.readJoints(asks, out)` is `ReadJoints(array)`, whose seven
  floats a joint come back as their bits in text, as `gpuParticles`' reads do.
  `scene.canTurnJoints` asks the host once, with an empty array, the first time
  any of the three is used. A host without them turns nothing and reads zeros.
- **`unlit` and `blend` are looks too.** `SetMeshUnlit(id)`, and
  `SetMeshAdditive(id)` for `"add"` or `SetMeshPremultiplied(id, texture)`
  for `"premultiplied"` (false) and `"premultipliedTexture"` (true), run
  after `twoSided` and before the fades, since a `soften` takes a blended
  mesh whatever its alpha. A blend is refused with a cutout, a splat or
  depthOnly, unlit with depthOnly, before anything is made; a blended mesh
  is left out of `bakeItems` with the depth-only ones.
- **`under` is a place in the order.** `SetMeshUnder(id)` puts a see-through
  mesh one render queue before the other see-through things, and is refused on
  a mesh that draws opaque. `scene.canDrawUnder` asks the host once.
- **`actor.light`** is `SetActorLight(id, ambient rgb, color rgb, intensity, x, y, z)`,
  sRGB, the direction the way it shines, sent at spawn only when given and
  again on each set; `null` is `ClearActorLight(id)`. A host without the call
  is refused before anything is sent.
- **`actor.flash` and the camera's `roll`.** A flash is `SetFlash(id, r, g, b)`,
  sRGB, sent only when given; the bridge keeps it in the actor's colour row
  with its tint. The camera sends `SetCamera` while its roll is 0, so an older
  host never sees the roll, and `SetCameraRolled` with it otherwise.
- **Shine is two scene globals and a strength.** `scene.shine` is
  `SetShinePictures(add, multiply)`, null for a picture not given, sent at
  the scene's start only when given and again on each set; the bridge keeps
  linear copies of their bytes. `loadModel`'s `shine` is `SetModelShine(id,
  mode, strength)` after the load and part of the load's key, so the same
  file at another strength is another model; `scene.mesh`'s is
  `SetMeshShine(id, mode, strength)` among the looks, refused on a splat.
  `actor.shine` is `SetActorShine(id, strength)`, which the bridge keeps in
  the alpha of the actor's tint, so a shining actor still batches. Each is
  refused before anything is made on a host without the call.
- **A texture's `frames` are a flipbook.** `SetMeshFlipbook(id, count,
  seconds, tileU, tileV)` then `SetMeshFlipbookFrame(id, i, picture)` for
  each, before the vertices; the bridge swaps the frames on the scene's clock
  (`SetWindClock`, which a flipbook keeps running as a sway does). Told apart
  from a picture by `"frames" in texture`, which a host object answers from
  its own fields.
- **`scene.waterline` is two globals.** `SetWaterline(on, y, r, g, b,
  strength)`, sRGB, merged with the last call so `{ y }` alone moves it; the
  first call needs `y` and `color`. The bridge zeroes it when the scene goes.
- **`ambient.occlusion` is the host's, set per scene.** `SetAmbientOcclusion(on,
  intensity, radius)`, with -1 for the host's own value, sent only when a
  scene's options or a `scene.ambient` call name it; the bridge puts the
  renderer's own settings back when the scene goes.
- **`scene.texture` and `scene.depth` are lent, not owned.** Each is onejs-react's `LentTexture`, made by one `lend` in `createScene`:
  each program or pass that reads it acquires it once and releases it when
  it stops, and the scene counts its own readers, so a release after the
  scene is disposed, or one too many, never takes a reader from the next
  scene. The bridge draws the scene into it only while one is counted.
- **The panel goes transparent while a scene is live.** `mount` reads its
  backdrop through `useBackdrop`, which is an external store rather than an
  effect, because a scene is created in a child's effect, which React runs
  before the stage's.

`ojplay add` of a cart with a `.glb` adds `com.unity.cloud.gltfast` to the
project's `Packages/manifest.json` (`ensureGltfast` in `cli/unity.mjs`), so the
project runs on its next open.

## 3D physics and paths

`useWorld` is Rapier (the deterministic build, pinned exactly) under oj's own
names: bodies, a character controller, queries, triggers, snapshots. The user
page is PlaySite's `docs/physics.md`; the design and its reasoning are
`PlaySite/docs/physics.md`. Rapier's name appears nowhere in the API, so the
engine stays oj's to change.

The engines are WebAssembly that oj loads lazily, the first time a cart makes a
world or a navmesh, or bakes light. `scripts/vendor-rapier.mjs`,
`scripts/vendor-recast.mjs` and `scripts/vendor-xatlas.mjs` write the glue
(with its `.wasm` import removed; xatlas-wasm carries its module inline, so
that script decodes it out), a version file naming the
module's sha256 and imports, and the module itself under `assets/@ojplay/wasm/`,
which every OneJS build copies to StreamingAssets as a package asset.
`src/wasm.ts` then picks the source per host, in this order:

1. `globalThis.__wasm`, OneJS's native link of the same module (QuickJS has no
   WebAssembly), used only when its sha256 matches;
2. a module handed over with `setWasmModule` (workerd cannot compile bytes;
   Node tests);
3. a fetch from `StreamingAssets/onejs/assets/@ojplay/wasm/<name>-<version>.wasm`.

Re-vendor after changing a pinned version, and tell whoever links the native
module: the import list is its contract. `rapier.test.ts` fails when the
vendored files and the installed package disagree, and when a new Rapier's
`World.step` does more than the pipeline call `world.ts` makes in its place.

`vendor-recast.mjs` also patches the glue it writes: Recast's
`NavMeshQuery.computePath` frees its Detour arrays only when it finds a path,
so every path not found (an end off the floor) kept one for good, and a
long-running world ran out of memory. The patch frees them on every return.
Each of its edits must match the method exactly once, so a release that
changes `computePath` stops the script; drop the patch once upstream frees
them itself. oj's own `path` no longer calls `computePath` (`wayOn` in
`nav.ts` takes its steps), so the patch now guards only code that calls the
glue directly. `nav.test.ts` counts the bindings' arrays across failed paths.

Things that are not obvious from the code:

- **Queries see a body the frame it is made.** Rapier's query tree updates only
  in `step()`, so bodies created or teleported since are tested one by one
  (`fresh` in `world.ts`).
- **Characters move inside the step.** `walk` is a held velocity that each
  `step()` applies for exactly one step before the engine's, so a character
  covers the same ground at any frame rate.
- **A snapshot is more than Rapier's.** Rapier's bytes, then oj's own JSON per
  character (held walk, vertical speed, standing, shove), per car (held drive,
  steering, wheel spin, where it is parked) and per body that does not turn,
  then the engine part's length, so a rewind brings a jump back mid-air. A car
  rebuilds its vehicle controller on the restored world. ASCII by hand, since QuickJS
  has no `TextEncoder`. The JSON also lists the colliders made or moved by hand
  since the last step (`fresh`): Rapier's query tree is only rebuilt in a step,
  so without them a world snapshotted before it stepped answered no ray, sight
  line, sweep or overlap until it stepped again.
- **`slide` keeps a walker per shape.** A sensor capsule in no collision group
  on a fixed body, which no query or contact sees; `restore` drops them with
  the orphans and they are made again when next asked for.
- **A kinematic body glides by a held velocity.** Writing `velocity` on one
  stores it, and each step moves its next position by it before the pipeline
  runs (`stepGlide`), so a lift needs one line; the snapshot keeps it. Static
  bodies throw on velocity, `push` and `addVelocity`, rather than ignore them.
- **A character hears both kinds of touch.** Its controller reports what it
  walks into; what a dynamic body runs into it with comes from the engine's
  contact events, deduplicated against the controller's through one set of
  touching handles, which the 5 cm check ends either way.
- **`walk` is along the ground.** The wish loses its component along up
  before it is applied, unless gravity is zero (a top-down world), where it
  walks every way.
- **`visibility` is one query and arithmetic.** The engine is asked once a
  look for the colliders in range, as `canSee` filters them. Each is cut by the
  plane the eye looks across, into convex outlines, segments and circles:
  a box, a hull, a capsule's middle, a cylinder, a cut mesh, a ball. A tilted
  capsule answers each ray itself. `physics/sight.ts` then casts in plain JS, a ray
  either side of each corner and tangent and where a part crosses the edge of
  range, and along round arcs to 5 mm. Rays find what is in their slice of
  the turn, nearest first, and each knows which part it stopped at, which is
  how `reaches` names the body under every corner of `outline` at no extra
  query (null past range). A static body's cut is kept until a body is
  placed by hand or the world restored. Tests sample 4000 points against
  `canSee` among every shape oj makes, in 2D and 3D. On Gunyard's yard (36
  boxes) a look takes 0.042 ms in Chrome and 0.17 ms on the 4x phone profile,
  within a fifth of the cart's own sight and a ninth of the ray fan it
  replaced; the one query is 0.008 ms of it.
- **A touch's `speed` is read from the solver.** By the time a step reports a
  touch the pair has stopped, so the speed is the normal impulse over the
  reduced mass, divided by one plus the bounce.
- **Actors follow in one crossing.** `syncActors` hands every moved body's
  placement to `ModelBridge.PlaceMany` as one `Float32Array`; an actor sits at
  its body's centre.
- **Between steps, actors are drawn between the last two.** When frames come
  faster than steps (smoothed frame under 0.8 of a step), each frame draws
  every actor `t` of the way from where the step before last left it to where
  the last one did: a step behind the engine, so a key shows one 120 Hz frame
  later, and never anywhere the engine did not move it through. Until runtime
  1.3.2 actors were drawn ahead of the last step along their velocity, swept
  against what they would reach; a car pushing a crate met that crate on every
  sweep and was held at its last step on every other frame, which a 120 Hz
  screen saw doubled (`examples/crate-yard/drawing.test.ts`).
- **A character rides what it stands on.** Only while something moves
  (`world.moving()`), a foot sphere swept down at the start of a step finds
  the body under it, before anything moves, and its motion over the step
  (kinematic: next pose; dynamic: velocity at the point) carries the
  character. Down is applied without the controller, which the body under it
  would otherwise stop; the rest goes through it, so walls still stop it.
- **A car is a driver.** `WorldCore` steps each driver after characters and
  before the pipeline. Rapier's ray-cast tyres creep down a slope braked or
  not, so a braked, stopped car is held after `updateVehicle` by its speed
  along its length toward where it stopped (`parked`), re-anchored when
  pushed more than 2 cm. Its wheels are placed from the chassis after the step.
  Wheel models given as `wheels` are carried: wherever the world draws the
  chassis (`WorldCore.drawn`), on a step or between two, each wheel is put on
  it there, rolled back by its last step's spin rate for the time before the
  step it is drawn at, so it never trails the car. A chassis with wheel models and no model of its own is still drawn,
  as a placement with a null actor that is never handed to the scene. They go
  with the car, destroyed or rewound away, as its chassis model does.
- **Rotations are Unity's.** `rotation.ts` converts yaw, pitch and roll the way
  `Quaternion.Euler` does, and `gltf.ts` mirrors glTF's x as glTFast does, so
  a mesh collider lines up with the model drawn from the same file.
- **Deterministic everywhere.** `parity.mjs` holds the hash of a fixed scene;
  Node, Chrome, workerd and OneJS's native QuickJS link all produce it.
- **A search too small for its nav still says success.** Detour's A* holds a
  node for each polygon it reaches, from a pool of a fixed size, and its
  corridor and corners go in fixed buffers; when either runs out, `findPath`
  or `findStraightPath` returns success with the way cut short. `computePath`
  passes that on, and to a cart it reads as "the floor goes no further". So
  `navNodes` sizes each query's pool from the nav's polygons (one node a solo
  polygon, four a tiled one, from 2,048 to Detour's most, 65,535, about 35
  bytes a node), the tiled nav growing its query as tiles are built, and
  `wayOn` asks again with room for every node when a corridor is longer than
  1,024 polygons (`__tests__/node-pool.test.ts`). A goal that cannot be
  reached now costs a search of all the floor its start reaches.
- **Recast's `detailSampleDist` is in cells.** Below about 0.9 the build reads
  out of bounds, so `nav.ts` leaves Recast's default.
- **2D nav is Recast on its side.** A floor quad over the static bodies'
  bounding box, every body stood up half a metre with its top facing down,
  walker height 1 and step 0; circles become 16 sides grown to stay outside
  the true circle. A world with gravity is refused.

`scripts/make-models.mjs` writes the examples' simple models (boxes and
cylinders in flat colours), so none of their `.glb` files lacks a source.

## Other people

`useRoom(name)` puts a game in a room with everybody else playing it.

```tsx
const room = useRoom("lobby", {
    onOpen: (myId, peers) => {},
    onJoin: (id, name, back) => {},   // back: the same player returning to its seat
    onLeave: (id) => {},
    onMessage: (from, data) => {},
})
room.send({ x, y })       // to everyone else
room.send({ x, y }, id)   // to one peer
room.id, room.peers, room.connected, room.isHost, room.hostId
room.name, room.nameOf(id)   // the signed-in handle, or a guest name like "Brisk Otter"
```

Quick play lets the site pick the room: `useRoom({ max: 12 }, handlers)` joins
the newest room of this cart with a seat, or starts one. `room.roomName` is the
room it chose; the host calls `room.setJoinable(false)` while a match is under
way so nobody is dropped into the middle of it, and `{ pool: "teams", max: 8 }`
keeps a mode's players together.

`room.inviteUrl` is a link to the cart's page that brings a friend into this
room (`?room=q.ffa.3`), while it has a seat and is joinable; otherwise they are
matched as anybody else. Runs from the editor get rooms of their own, so
testing a change never puts you in a match with the cart's players.
When a live edit remounts the cart, the player keeps their seat: the old
socket stays open for `SEAT_WAIT_MS` (1.5 s) after the unmount, a `useRoom` for
the same room mounted in that time connects with the same seat, and the relay
gives it the old socket's place, so the id and name stay and the other players
hear no leave and no join. The replacement starts disconnected and shows its
peers when the relay welcomes it. An unmount nothing replaces leaves
`SEAT_WAIT_MS` later; `room.close()` leaves at once.

A dropped connection that comes back within a minute gets its own id and name
back, so a game keeps its score; `onJoin` says `back`. A page that is hidden (a
locked phone, a tab in the background) stops being host, so whatever the host
runs moves to somebody still playing.

**The site is a relay and runs no game logic**, because a game here is a
JavaScript bundle and half of it living on a server would end "fork this and
change it". The rule that makes a dumb relay safe is worth stating twice:

> Every client is the authority on itself and on nothing else.

You broadcast where you are; you decide when *you* died. A kill is not a message
anybody can send, so the worst a liar can do is refuse to die, which makes them
strange to watch and harms nobody else's game. Let the bigger player declare the
kill instead and you have handed every client the ability to eat anyone at any
distance.

Shared state that needs one owner (a food field, a round timer) goes to the
host, and the room decides who that is: `room.isHost`, `room.hostId`, and
`onHost` when it changes. It used to be "the lowest peer id present", evaluated
by each game, and that elected sockets whose browser had already gone: only the
relay knows who is still connected. The header of `room.ts` has the story.

Budgets: 24 peers a room, 8 KB a message, 60 messages a second a socket. Send
position at about 15 to 20 Hz and interpolate between updates rather than
sending every frame. A busy room gathers what it sends you into one frame every
33 ms; you still receive single messages, in order.

`examples/big-fish` is the reference, and its `ocean.ts` header is the longer
version of the argument above.

## Leaderboards

```tsx
const board = useLeaderboard({ limit: 6 })   // board.entries: {name, score, at}[]
if (scores.available) board.submit(points)   // never throws
```

Submitting needs a short-lived token the host mints when it serves the game's
document, checked against the game it was minted for. **That stops a stranger
with curl and nothing more.** A player can read the token out of their own page
and post whatever they like, and nothing short of running the game's rules on a
server would change that. These boards are for bragging, and the site says so
where people can read it rather than implying a rigour that is not there.

A run from the editor has a board of its own: what you score while testing
shows on that board and never on the cart's public one.

Guard the call so one run posts one score: a frame loop notices the end of a
game sixty times a second.

## Transforms

`Transform2D` is onejs-react's; oj's subclass only overrides `makePoint`, so
`point()` returns oj's `Vector2` instead of a CS one. Painter2D has no transform
stack, so coordinates are transformed as they are recorded. `t.path(painter)` wraps only the ops that take coordinates; colours,
widths, fill and stroke stay on the painter. Mirroring Painter's whole surface
would mean editing the transform every time Painter grows a feature.

`arc` is never silently wrong. Under translation, rotation and uniform scale it
is forwarded natively, so behaviour matches an untransformed arc exactly. Under
non-uniform scale, skew or reflection it is flattened into cubic beziers,
because a circle under those is an ellipse that Painter2D's `Arc` cannot
express. `arcTo` is deliberately absent rather than approximated: calling it is
a compile error, which beats a runtime surprise.

## What a game can reach, which takes two mechanisms

**Filtering the export surface.** Anything in onejs-react whose public API requires building or
receiving a C# object is left out of `oj` rather than shipped as a landmine.
(A game may still name C# itself; see below.)
onejs-react's `Transform2D` was the sharp one: its `point()` returns
`new CS.UnityEngine.Vector2`, so oj exports a subclass whose points are oj's
`Vector2`. The full list with reasons is the header comment in
`src/index.ts`, and `surface.test.ts` enforces it, so a future
`export * from "onejs-react"` fails the suite instead of silently reintroducing
the landmines.

**Shadowing the globals**, which is the half that is easy to forget. Filtering
exports does nothing about global scope: after the bootstrap runs, the bridge's
plumbing (`__cs`, `__releaseHandle`, `__registerCallback`), the filesystem
(`readTextFile`, `writeTextFile`, `deleteFile`) and the runtime's internals are
sitting on the embedding page's `globalThis`. So the container evaluates a
bundle through `evaluateBundle` in `sandbox.ts`, which runs it inside a function
whose parameters shadow them (`SHADOWED_GLOBALS`), plus every browser-only
global (`document`, `window`, `AudioContext`, `XMLHttpRequest`, ...), because a
game that reaches for one can never leave the web (`BROWSER_ONLY_GLOBALS`).

**`CS`, `useExtensions` and `$typeof` are deliberately not shadowed**: a game
may name C# directly, since oj cannot wrap the long tail of UnityEngine and the
BCL. The price is a promise: a published game is pinned to its runtime version,
so whatever `link.xml` preserves is that version's permanent API, and a runtime
version may only ever add to it (PlayRuntime/README.md,
`Tools/link-surface-check.mjs`).

That shadowing only works because **`oj` is an esbuild external the container
preloads**, not a dependency bundled into each game. The reconciler calls `CS`
at runtime, so if it shared a bundle with game code, any shadow that hid `CS`
from the game would break the reconciler too. Externals are a prerequisite, not
a size optimisation, though they also cut a game bundle from a couple of hundred
kilobytes to a handful and make the runtime version pin mean something.

`compileStyleSheet` is injected rather than shadowed, and that is not optional:
onejs-unity's uss-modules and tailwind plugins both emit a bare call to it into
every bundle that uses CSS Modules or Tailwind.

Both mechanisms are compatibility and ergonomics decisions, **not security
ones**, and the shadowing is a strong default rather than a jail: `globalThis.CS`
walks straight past it. The iframe sandbox and the CSP on the game origin are
what keep the platform safe. These keep it changeable, and a game that
deliberately tunnels to `globalThis.CS` is out of contract and free to break.

## Writing a game

```tsx
import { useState } from "react"
import { View, Text, mount, useFrame, input } from "oj"

function Game() {
    const [jumps, setJumps] = useState(0)
    useFrame(() => { if (input.keyboard.wasKeyPressed("Space")) setJumps(jumps + 1) }, [])
    return <View><Text>{`jumps: ${jumps}`}</Text></View>
}

mount(<Game />)
```

No build config and no root plumbing: `mount()` knows where to
render because the container told the runtime. `examples/` holds complete games written this
way, and they typecheck against `oj` exactly as a published game does:

| Example | Bundled | Exercises |
|---|---:|---|
| `starter` | 2.1 KB | What `/new` scaffolds: one screen, one loop, nothing else |
| `pendulum` | 1.8 KB | A frame loop, and dt as the whole reason it runs the same everywhere |
| `tally` | 3.0 KB | One reducer: every change is a named action, so undo is the log walked back |
| `one-note` | 2.8 KB | One clip, loaded once, played at five pitches |
| `first-shader` | 5.7 KB | A shader file (`ripple.sl`) and the one uniform a slider writes |
| `arcane-portal` | 11.9 KB | A shader written in Magerie, unchanged, with a colour and a speed the player drives |
| `wordie` | 82.6 KB | Turn-based input, CSS Modules, a seeded daily word |
| `falling-blocks` | 9.8 KB | Real-time gravity and key repeat off the frame delta |
| `twos-company` | 9.2 KB | USS transitions animating a board, stable ids across a move |
| `fireworks` | 3.7 KB | Particles, and sounds shipped as the game's own files |
| `space-junk` | 8.9 KB | `useDrawing` drawing a whole arcade game in one path, every frame |
| `murmuration` | 5.1 KB | A spatial grid, and a simulation that has to stay order-independent |
| `wayfinder` | 8.0 KB | Retained-mode elements where almost nothing changes per frame |
| `drop-everything` | 4.5 KB | The physics world, and a pool because bodies cannot be added |
| `particle-lab` | 11.4 KB | Sliders driving a real config, printed back out to paste |
| `solitaire` | 11.6 KB | Drag and drop, suits drawn as paths, no pointer handlers at all |
| `big-fish` | 8.3 KB | A room, a leaderboard, and a relay you cannot trust |
| `block-party` | 14.5 KB | The same well as falling-blocks, drawn as one path because a room holds 24 of them |
| `squiggle` | 12.2 KB | A field every client lays from one seed, so a join needs no handshake |
| `sumo` | 12.2 KB | A physics world and a room at once, and a shove nobody can be told they took |
| `quickdraw` | 10.0 KB | A reaction measured with no clock to share, and a board that sorts the wrong way |
| `fire` | 1.5 KB | Tinder: a fire from two noise fields, a mask and a ramp, in `fx` |
| `ember` | 10.8 KB | A fire written as a shader file, with the file on screen beside it |
| `tuner` | 9.0 KB | Three uniforms, the shader that reads them, and its TypeScript source side by side |
| `foobar` | 2.1 KB | A test bed for the asset path |

Every one typechecks against `oj` exactly as a published game does, the
logic in each is tested without a screen, and `npm test` also runs `ojplay test` on
every one in the real container (`cli/examples.e2e.test.ts`): its
`playtest.mjs` when it has one, otherwise a smoke run that boots it and fails on
a console error or a row that looks wrong. Three examples failed that for
months with nothing running them (#3).

The four after `starter` are deliberately the smallest thing that teaches one
idea, and nothing else: a frame loop, a reducer, a sound, a shader. They are
where to send somebody who has not written one of these before, and each is
short enough to read in full before the page finishes loading.

Four of them are worth reading for a decision rather than a mechanic.
`wayfinder` uses elements where the arcade games use a painter, because a search
changes four squares a frame and leaves a thousand alone. `drop-everything`
creates every body it will ever have up front, because a physics world cannot
grow. `solitaire` reads the pointer through `input` in a frame loop rather than
through React's pointer events, for the reason in the input section above, and
gets touch for free. `big-fish` is the one to read before writing anything
multiplayer.

**Input events queue to the frame boundary.** A browser delivers a keydown
whenever it likes, including between frames. Applying it on arrival stamps it
with the frame that is already ending, so game logic reads it as last frame's
press and `wasKeyPressed` is false. `beginFrame` drains the queue first, so a
frame sees exactly the events that arrived since the previous one.

**Before an example ships:**

1. `ojplay typecheck` passes.
2. A `playtest.mjs` drives every control and checks what it changes, not the
   text beside it (`examples/arcane-portal/playtest.mjs`).
3. `ojplay test playtest.mjs` passes. That also fails on a console error, on a
   centred row whose controls do not line up with their labels, and on a
   control within 8px of its neighbour. `npm test` runs it for every example.
4. A value that changes (a slider's readout, a score) sits in a fixed-width
   box, right-aligned with tabular digits, 12px from the control it reports,
   so it neither jitters nor touches the control (`examples/arcane-portal`).
5. Once it is live, `node Tools/playtest/rows.mjs <sid>` runs the same row
   checks on the published page.

## The command line

`ojplay` is this package's `bin`: `npm install -g ojplay` once, then `ojplay <command>`
anywhere. `npx ojplay <command>` needs no install, and is what agents are told.
Inside a cart with its own ojplay in `node_modules`, the global `ojplay` runs that
copy, so the version that builds the cart is the one it chose. A flag that
copy does not know (its own `args.mjs` is asked first) is refused before it
runs, naming its version and `npm install ojplay@latest`, rather than left to the
copy to judge a flag it has never heard of (learn Mac, 6 Nov 2026: `push
--unlisted` handed to a 0.14.0). Once a day at most, a global `ojplay` at a terminal says in one line when npm has a newer one.

A cart's repository is two files, `index.tsx` and `oj.json`, because the site
builds it and the editor's tree should be the cart and nothing else; what a
terminal needs is written by `init` and gitignored like `node_modules`:

```bash
ojplay add @singtaa/lightning   # use another cart: oj.json gets its newest version, .oj/carts its source and art
                             #   (in an empty folder, starts a cart that uses it; no account needed)
ojplay update          # the carts this one uses, to their newest in the same major (--major: newest of all)
ojplay remove @singtaa/lightning   # stop using it; names the files that still import it
ojplay init            # package.json, tsconfig.json, env.d.ts, ignore rules (.git/info/exclude in a clone); then npm install
ojplay init --unity    # in Assets/<Name>/~ of a Unity project: a JSRunner project and prefab, installed and built
ojplay build           # bundle the cart the way the site does; errors as file:line:col
ojplay build --unity --out <dir>   # for OneJS, a cart at a Unity project's root (--watch, --production)
ojplay typecheck       # tsc --noEmit
ojplay run             # the cart in the site's real container, in a local headless Chrome
ojplay run --headed --sound   # in a window, with the cart's sound out loud; every other run is silent
ojplay test playtest.mjs   # run, then drive the cart from a script (no script: a smoke run); the page is the size the script exports as export const window = [w, h], else 960 by 540 (--window overrides)
ojplay bake [script.mjs]   # run on the GPU and write each light file scene.bake(name) baked here into the cart
ojplay status          # main's build, why the tip differs, and each cart with what it runs and who can play it (--json for scripts)
ojplay list            # every cart on the account, a repo's carts each on a line
ojplay login           # print a play.onejs.com link; after Allow there, this machine can push
ojplay logout          # forget that login, here and on the site
ojplay theme add kawaii --invoice IN...  # one of OneJS's themes from onejs.com, into this Unity project or cart, with the Asset Store invoice number of OneJS, needed once on a machine. A cart gets one only when play.onejs.com's engine can run it
ojplay theme add kawaii --demo  # its demo too: in the app, or in an empty folder as a cart of its own
ojplay push            # push the branch you are on: every cart following it moves, a branch with none gets an Unlisted one; exit 1 if the tip did not build or nothing was committed
ojplay push --unlisted # a cart's first push: its first cart Unlisted rather than Public
ojplay new "Name"      # start a cart here: the starter in a new git repo, no account; its first push makes it on the site
ojplay clone @h/name   # clone a cart; git pull and push in it work with OJ_TOKEN or the login
ojplay runtime         # fetch the container into ~/.onejs-play (--runtime <version>)
```

**`new` starts a cart on this machine.** It writes the starter (the same
files the site's New makes, from `examples/starter` through
`build/starter.mjs`) into `./<name>`, makes it a git repository on `main`
with one commit, and sets `init`'s tooling up beside it, ignored. No account
and no network. The first `push` in a cart with no `origin` makes its repo on
the site, empty and public, under oj.json's `name` (logging in first when
there is no login), sets `origin` and pushes `main` with its upstream. With
`--private` it asks for a private repo instead, whose first cart is Private
(a site that refuses one makes and pushes nothing); on a later push to a public repo,
`--private` pushes nothing and says so. With `--unlisted` the first cart is
Unlisted from the moment the repo is made, never in the site's list until its
owner makes it Public; on a later push to a repo whose main cart is Public,
`--unlisted` pushes nothing and says so. The
site makes it empty because its usual create commits the starter, which a
history begun here could never fast forward onto. A name the account already
has is refused there, with that cart's address, and nothing is made.

**`init --unity` makes a clone a JSRunner project in place.** Clone the cart
to `Assets/<Name>/~` in a Unity project that has OneJS (Unity ignores a folder
named `~`, which keeps the source and `node_modules` out of the import), then
run `ojplay init --unity` there. It writes JSRunner's own default files
into the clone, read from the OneJS the project installed rather than copied
into this package, points the build at the entry `oj.json` names, and puts a
PanelSettings and `<Name>.prefab` beside the clone. Every file it writes into
the clone goes in the repository's info/exclude, so `git status` still shows
the game and nothing else. Then it installs and builds. Dragging the prefab
into a scene runs the game, and JSRunner rebuilds on save from then on. A clone
added with `git submodule add` works the same way: its exclude file is asked
of git rather than assumed to be `.git/info/exclude`. The template table in
`cli/unity.mjs` mirrors `templateMapping` in OneJS's `JSRunner.cs`, and the
container's test holds the two together.
A template the installed OneJS does not ship is skipped, so an older OneJS
still works, and `CLAUDE.md` (the line `@AGENTS.md`) is written only where
there is an `AGENTS.md`, as JSRunner writes it.

The cart's files sit at their own names in the repository, and OneJS reads a
JSRunner project's files from `~/assets/`. So the build `init --unity` writes
carries `assetsPlugin()` (`ojplay/unity`), which copies every file the
site would serve into `assets/` before each build, keeping its folders. The
copies are excluded from git, the site refuses a top-level `assets` folder so
none of the cart's files can be in the way, and a copy is removed once its file
leaves the cart (only a copy the plugin wrote, never a file put there by hand).
The cart's page folder, `page/` at its root (the store page's text and
pictures, named once in `ojplay/build/page`), is left behind with `.oj/`: it is
never copied into `assets/`, never listed in a root cart's `files.json`, and a
used cart's is not copied into `assets/<key>/` either, so a player never carries
it.

**A cart at a Unity project's root needs nothing of Unity's inside it.** With a
OneJS whose JSRunner links carts by name, `ojplay add @handle/name` at a Unity
project's root puts the cart in `<Name>/` beside `Assets` (a submodule when the
project is a git repository and the cart is yours, its pinned build when it is
somebody else's), sets it up as any cart is set up (`ojplay init`, then `npm
install`), and writes `Assets/<Name>/` with a PanelSettings and a prefab whose
JSRunner names the cart. With an older OneJS it takes the cart into
`Assets/<Name>/~` as above. OneJS builds the cart with `ojplay build --unity
--out <dir>`, which writes `app.js.map.txt`, `app.sl.json` and `files.json`,
then `app.js.txt` last, and nothing inside the cart: the cart builds by the
site's rules from its own `node_modules`, and a prologue tells oj and the
loaders where its files are (the cart's folder in the editor, used carts under
`.oj/carts`; `StreamingAssets/onejs/carts/<folder>` in a player). The contract
is `Specs/ROOT_CARTS.md` §5.4a in the OneJS container, and changes there first.
`ojplay typecheck` says once when a cart names `CS`, Unity's C# API: such a cart
runs only on a Unity host.

**`ojplay run` runs what ships.** It fetches the container the site serves at
`/runtime/<version>/` (the pin from `/api/version`, or `--runtime`) into
`~/.onejs-play/runtime/<version>/` once, serves it with the cart's bundle and
assets from a local origin, and boots it in Chrome the way the sandbox
document does: `__ojPlay.load(source, manifest)`. A desktop build of the
container was considered and rejected: it would be a second runtime, on
QuickJS rather than V8, and the bugs that matter (the 1.0.12 Task that never
settled) were WebGL-only. Headless by default; `--headed --watch` opens a
window and swaps a fresh build in on every save without reloading the
runtime, which is the container's own hot path and takes about ten
milliseconds. The boot's `startGame` commits the new cart's first render
inside that call (`flushSync`), so the old picture stays until the new one
replaces it; the Play editor's Run swaps the same way. A save under `--watch`
keeps the cart's state where the new code still fits it, and what `useKept`
hands on (onejs-react's README says what is kept), so a local build keeps
component names (`keepNames`). It exits 1 if the cart logged a console error, `Property not
found` included.

The command ends through `leave` (`cli/closing.mjs`), which lets its words out
first: `process.exit` cut what a program reading ojplay got at 8,192 bytes on a
Mac.

Closing a run, `ojplay run` or `ojplay test`, comes after its verdict and never
changes it (`cli/closing.mjs`). When a step of the close (Chrome, its profile,
the git calls that keep a recorded pipeline set) takes over 2 s, the run says
each step's length. A step that has not finished in 20 s is given up on and
said as `closing hung:`, with the Chrome processes still running, so the
prompt comes back with the verdict. The e2e sweep fails a run that says so,
under that name. Chrome is asked for its own list of processes first, and
each one it names is ended directly and watched until it has gone, so the
kill starts no process of its own (taskkill and PowerShell ran 30 s late on a
windows-latest runner held by a stalled run, 22 Nov); a hung close names
that list, what outlived the kill, and the machine's free memory. A process
list or count that ran out of time says so rather than reading as none.
Every run then says what drawing cost, from Chrome's own list: `chrome's CPU
over its 9.8 s at 12.4 frames a second: GPU 11.2 s (1.14 cores), ...`. In
software drawing (headless without `--gpu`) the GPU process's CPU follows the
frames it draws, about 0.2 cores per frame a second on a Mac's SwiftShader,
and it draws as fast as it can, so `oj test` puts it below normal priority
(`drawing below normal priority` after the renderer line): Chrome raises its
GPU threads on Windows, and there the drawing held windows-latest's timers up
to 12.4 s late. The e2e sweep prints the line for every run,
with how late its own timers fired meanwhile, and lists the runs whose GPU
process used over one core.

**`ojplay test` hands a script the running game.** The script's default export
gets a `Game`: `read()` (the text on screen, top to bottom), `find(text)` (where
it is, `{ x, y, width, height }`, once laid out), `click(x, y)`,
`drag()`, `move()` in stage pixels (page CSS pixels), `press("KeyA")`,
`hold("KeyA")` (returns a release function), `type("crane")`, `wait(ms)`,
`until(predicate)`, `stage()`, `eval(js)` in the page, `shot(file)`, `reload()`
(the cart starts over in the new code; `reload({ keepState: true })` goes on as a save does),
`rowProblems()`, `errors` and `console`. A thrown error fails the run, and so does a
console error or a row that looks wrong (`cli/rows.mjs`, measured from resolved
layout): in a centred row, a slider's track, a toggle's box or a text field's
input off the row's centre line; in any row, a control within 8px of its
neighbour, measured from a text's ink rather than its box. Rows without a
control are the design's own, and so is a child positioned absolutely. When the script throws,
a screenshot lands in `.oj/failed.png`; call `shot(file)` for one otherwise.
`examples/wordie/playtest.mjs` is the one to
copy from. With no script, `ojplay test` lets the cart run `--for` seconds
(default 2) and applies the same checks.

**`ojplay film` makes a video of a cart, every frame of it.** A recording of the
screen drops what the machine is too slow for. Here the page's clock
(`cli/film-page.mjs`, the document's first script) goes one frame a step:
`performance.now`, `Date`, timers and `requestAnimationFrame` are all its own, so
Unity, the cart and its animations move exactly 1/60 s however long a frame takes
to draw. The next step waits until the picture is with ffmpeg, which has to be
installed. The sound is the cart's own audio graph rendered up to the same clock,
since an `AudioContext` in that page is an `OfflineAudioContext`: a sound is heard
in the frame that played it. Music streamed through a media element is not, since
such a graph does not take one.

The script is a test script, and the same one runs under `ojplay test`: `wait`,
`press`, `click`, `drag` and `until` take the cart's time, `step(n)` is exactly n
frames, and `cut(fn)` leaves out what `fn` does (a menu, a load). The cart starts
over once its files are here, so a film begins at its first frame.
A take that starts in the middle plays up to it inside a cut. The keys go down in
the same frames filmed or not, so every take from one script is of one ride:

```js
export const window = [1920, 1080]          // the size without one, at 60 frames a second
export default async function (cart) {
    const w = await cart.cut(async () => {
        const held = await cart.hold("KeyW")
        await cart.wait(12000)
        return held
    })
    await cart.press("Space", 200)          // the film starts here, twelve seconds in and rolling
    await cart.wait(3000)
    await w()
}
```

`--from` and `--to` keep a stretch of the script's play; the rest runs without
being kept, as fast as the machine goes. While a cart waits for its programs
to compile it stands still, and that time is nobody's frame. Exit 0 with a film, 1
on a console error or a script that failed, 3 when no frame was filmed.
`cli/film.e2e.test.ts` films a cart that shows its own frame number and reads
every one back out of the video, with the ticks it played.

**`ojplay bake` writes the light files a cart names.** It runs the cart on
this machine's GPU with the page given a light host (`LIGHT_RECORDER` in
`cli/local.mjs`, handed to the container by `host/boot.mjs` before the cart
runs), drives it with the script first when there is one, and waits until
every `scene.bake(name)` has ended and stayed ended for a second. A file that
was current is left alone; one baked here is written under its name, which
must be a `.png` in the cart's own folders. Each name is printed with its size
and how long it took. Exit 0 when every file was written or current, 1 when
one failed, stopped or had not finished within `--for` seconds (60 by
default), and 3 when no named bake began in the first 5 seconds. A run that
logs a console error writes nothing, and a container without `setLightHost`
exits 1, since it cannot say whether the cart bakes.

**A pressed key is its own press.** `press`, `hold` and `type` wait for the
container to run a frame after each key goes down and after it comes up. A
frame knows which keys went down since the last one but not in what order, so
two presses that share a frame reach a game's loop in whatever order it checks
them. A player never lands two keystrokes in one frame; a script can, and
right after start the container's first frame lasts seconds: Wordie's playtest
typed CRANE into it and submitted ACENR (#3). Keys go down the way a real
keystroke does, `keyDown` with its text (Enter types `\r`) or `rawKeyDown` when
it types nothing, and the page is the focused, visible tab: headless Chrome
otherwise opens it unfocused and hides it at the first key, and a hidden page
runs no frames. `cli/fixtures/keys` presses every named key straight after
start and requires each to arrive alone and in order.

**Timers keep a browser's order.** `cli/fixtures/timer-drain` sets an 8 ms
timeout beside one that awaits, and requires the await to resume before the
8 ms one runs, as it does on the page's own timers, which it reads beside them
as the control. It names runtime 1.6, the first container that runs each due
timer as a task of its own, so the sweep waits for that line.

**Ground fogs as anything else does.** `cli/fixtures/ground-fog` draws the
same grey plain, under a texture, as a splat and as a splat whose layer is
triplanar, near and half into a red fog, and requires the four to match at each distance from the middle pixel of the
page's screenshot, after fog has moved the plain one at least 40 levels. The
first 1.6 containers stripped the splat's fog variants, so its far quad stood
unfogged. Its splats have no `variation`, which shades a splat by where it
lies (0.89 at the origin) and would set it apart from the plain grey. Then
every law (linear, exp, exp2, and exp and exp2 with height) on a plain ground
(ModelLit) and a splat one (GroundLit), straight down and on a slant to a point
120 m off: each middle pixel must be the same view unfogged, moved toward the
red fog in linear light by the share a numeric integral of the density along
the ray gives, within 3 levels. Measured on runtime 9.9.91 (9 Nov 2026), the
worst law was 0.95 levels off on WebGPU and on WebGL 2 alike. It names runtime
1.8, so the sweep waits for that line; `ground-fog.test.ts` feeds the check a
passing set of pixels, an unfogged splat, an unfogged triplanar layer, no fog at
all, an exp2 drawn as no fog, a GroundLit height fog drawn at one density, and
a page of the wrong size. The playtest sets its own page to 240 by 135, since
a run drawn in software is as long as the pixels it draws: at `oj test`'s 960
by 540 its 32 readings took 156 s on ubuntu-latest and ran past the sweep's
180 s on windows-latest, and a quarter the width reads the same pixels to
within a level in 27 s where the full size took 69.

**The depth is the distance along each ray.** `cli/fixtures/scene-depth`
draws a wall 10 m ahead across the left half of the view and the sky to its
right, and `check.sl` reads `scene.depth`, painting each pixel green where it
holds the distance along that pixel's ray to the wall (or the far distance, for
the sky) and red where it does not, with the black band down the wall's edge
left out. Pure colours, so the screenshot's verdict survives the colour space.
Read alone and then beside `scene.texture`, each half must be 99% green; then,
with the wall expected a metre further, the wall must turn 99% red, so a run
shows the check can fail on the build it measures. On runtime 9.9.99, which
has no `scene.depth`, it read 100% red throughout and exited 1. It names
runtime 1.8, so the sweep waits for that line; `scene-depth.test.ts` feeds the
check a pass, a depth of the eye's z, a sky that is not the far distance, a
depth wrong only beside `scene.texture`, a check that stays green whatever the
wall, and a black screen. The orthographic camera and the full float fallback
cannot be reached from a cart and are OneJS's `SceneDepthEditModeTests`.

**A glossy mesh glints, and water deepens.** `cli/fixtures/mesh-material` draws a grey quad from
straight above with the sun nearly behind the camera, so its middle pixel sees
the sun's mirror image: made rough (every mesh before runtime 1.8), at
`roughness: 0.15` and at `metallic: 1`, then the rough one given a roughness
and a colour after it was made. The glossy quad must outshine the rough one by
40 levels and the metal one fall 20 below it; a roughness set after must draw
as one given at creation within 4, and a red set after must draw red. Then a
white see-through quad a quarter metre over a black floor: with `soften: 1` it
must fall 30 levels toward the floor, and 3 m deep under a red `deepColor` over
a metre it must draw red. Last the glossy quad under a `normalMap` tilted 0.8
one way everywhere must lose half its glint, since the sun's mirror image
turns away from the camera. It names runtime 1.8, so the sweep waits for that
line; `mesh-material.test.ts` feeds the check a pass, a glossy quad without a
highlight, a metal quad that still scatters, a roughness and a colour set after
that drew nothing, a shore that does not fade, deep water that keeps its
colour, a normal map that bends nothing, and a black screen.

**A softened glow fades into the ground in every blend.** `cli/fixtures/soft-glow`
stands an unlit glow quad upright through a grey floor, seen from 45 degrees
above, as a spell's glow meets the ground, in each blend a mesh has: `"alpha"`,
`"add"`, `"premultiplied"` and `"premultipliedTexture"`. Each is read twice,
the quad just above the line where it meets the floor against the floor just
below and against the quad's body a metre up. With no `soften` the quad must
end in a hard line there (the seam at least 0.6 of the body), or nothing in the
run can see a cut; with `soften: 1` the seam must be at most a quarter of the
body, and the body must keep 80% of its unsoftened step. On runtime 1.10.1 the
seam reads 1.00 without and 0.10 to 0.13 with, on WebGPU and WebGL 2 alike; a
soften too small to fade fails all four blends. It prints `BACKEND`. It names
runtime 1.10, so the sweep waits for that line; `soft-glow.test.ts` feeds the
check a pass, a softened glow still cut off at the floor, a soften that fades
the whole glow, no glow, no cut to see, and an unlit floor.

**A shine follows which way a surface faces.** `cli/fixtures/shine` lights two
grey squares with a white ambient alone, both given an `"add"` shine: the left
faces the camera, the right faces up and toward it, and the scene's picture
(`top.png`) is bright only in its top 40%, where a surface facing up as the
camera sees it reads. With the picture the right square must gain 40 levels
and the left move at most 6; at `actor.shine` 0 the right must be back within
6 of its plain reading. On a local 9.9.234 (the shine branch) the right square
reads 131, 255 and 131 and the left 131 throughout, on WebGPU and WebGL 2
alike; 9.9.233, without shine, fails. It prints `BACKEND`. It names runtime
1.11, so the sweep waits for that line; `shine.test.ts` feeds the check a
pass, no shine, a shine that ignores the facing, a share of 0 that still
shines, and squares that are not lit.

**A load budget reaches the engine.** `cli/fixtures/load-budget` calls
`setLoadBudget(4)`, loads two models under it and sets it back to 0, reading
OneJS's `ModelBridge.LoadBudget` by its C# name at each step: 4 while they
load, `setLoadBudget(-1)` refused, both models loaded, 0 after. On a local
9.9.240 (the 1.11.0 candidate) it passes; 1.10.1, whose `oj` has no
`setLoadBudget`, fails at the first call. It names runtime 1.11, so the sweep
waits for that line; `load-budget.test.ts` feeds the check a pass, a runtime
without the call, a budget the engine never saw, a negative budget taken,
models that did not load, and a budget left on.

**A mirror shows the sky, and only when asked.** `cli/fixtures/sky-reflect`
draws a chrome ball side on under a blue sky with an orange horizon. Not
asked, it prints the screenshot's SHA-256 as `UNASKED`, so two runtimes can
be compared byte for byte; asked with `scene.reflections = "sky"`, the ball's
middle must lead red over blue by 40 levels (the horizon) and a point higher
up lead blue over red by 40 (the sky); not asked again, it must draw the
first screenshot's bytes. It prints `BACKEND`, WebGL 2 by default and WebGPU
with `--gpu`. It names runtime 1.8, so the sweep waits for that line;
`sky-reflect.test.ts` feeds the check a pass, a flat reflection, an upside
down sky, a scene that changed after reflections went off, and a black
screen.

**A crowd nobody sees costs next to nothing.** `cli/fixtures/crowd` spawns
skinned people (`person.glb`, written by `scripts/make-person.mjs`: 1,600
triangles, 20 joints, ten clips, a 256 px picture, the size of a low-poly
villager) before the camera or behind it, as its playtest asks through
`globalThis.crowd`. The playtest times 400 of them behind the camera by what
Unity's main thread spends in a frame, which a screen's refresh does not
round up: an empty scene, the crowd, and the crowd with every mesh made to
update off screen again, as each did before runtime 1.9 (glTFast's default,
which OneJS's `ModelBridge.Skin.cs` now turns off). The crowd must cost at
most a quarter of what it costs made to update, and making it update must
cost a millisecond or the run could not tell. On runtime 1.8.0 the share read
1.06 and the run exited 1; on a build with the fix, 0.04 on the GPU and 0.01
in software. It names runtime 1.9, so the sweep waits for that line;
`crowd.test.ts` feeds the check a pass, a crowd that costs what an updating
one does, a cost half way back, a run that cannot tell, a main thread that
was not read, and a crowd that was not the one asked for. The cart also
answers `frames()` for a bench: `set({ count, seen, clips, move, shadows })`
puts `seen` of them in view and the rest behind the camera.

**A loaded picture and a model's own go through tex as their bytes.**
`cli/fixtures/gear` (files written by `scripts/make-gear.mjs`: the crowd's
person as `body.glb`, six small pieces each its own model, the same body
with the six as parts of its file, and `paint.png`, a layer with a solid, a
half see-through and a clear band) reads back the body's own picture
through `model.texture` and `tex.image`, `paint.png` through `tex.image`,
and the paint composed over the body, and holds each to the files' bytes
premultiplied, within 2 levels. On 9.9.212 (a local build) all 30 texels
read exact on WebGPU. It names runtime 1.11, so the sweep waits for that
line; `gear.test.ts` feeds the check a pass, a picture left in linear
light, paint left straight, a composite that dropped the body, a model
with no picture, one texture made two pictures, a missing part, and a run
that read short. The cart also answers a bench (onejs-play #10's measure):
`set({ count, mode, clips })` dresses a block of bodies `plain`, in
`pictures` of their own, with the six `pieces` hung on joints, `both`, as
`parts` of one file, or with those parts `hidden`.

**A see-through sheet's first frame draws what its later ones do.**
`cli/fixtures/first-frame` makes a sheet softened by the depth behind it,
scattered over a black floor that is deep under one half and a quarter metre
down under the other, only when its playtest asks, so the first frame to draw
it is the first to use its pipeline. The playtest reads the canvas in the page
right after each of the first six frames is drawn (a screenshot would show
whichever frame the compositor had) and fails a frame more than 3 levels from
the last, a shallow half not darker than the deep, a black screen, and no
frames read. It is the Play container's half of a Direct3D 12 editor quirk
(the first render after a fresh compile drew this sheet over white, OneJS
`MeshDepthFadeEditModeTests`); `first-frame.test.ts` feeds the check each
failure.

**A triplanar layer keeps its size on a steep face.** `cli/fixtures/triplanar`
draws two 70 degree faces 48 m high in red and green bands, one splat read at
its uvs (laid flat, 4 m a repeat) and one whose layer is `triplanar: 4`, and
counts the colour edges down a column of each in the page's screenshot. The
triplanar face must repeat every 4 m within 5%, and the uv face must stretch
past 8 m (it reads 12, since 48 m of height spans 16 m of plan). The 5% is the
count's own grain: edges are counted whole, so a count is off by one at most,
half a repeat in the twelve the face carries, 4.2%. Before the layer existed
the cart was refused by the bridge, and drawn plain on both faces it read 12 m
on each; `triplanar.test.ts` feeds the check a passing pair, a stretched
triplanar face, two faces alike and no face at all.

What the harnesses in `Tools/playtest` learned applies here unchanged, and
their README's section on instruments that report clean answers while
measuring nothing is the thing to read before writing a check: count letters
rather than test membership, compare an identity or a movement rather than a
constant, and open the screenshot.

`cli/chrome.mjs` is also what the production harnesses in `Tools/playtest`
launch and speak to, so the launcher and the protocol client exist once.
Chrome is found in the usual places or named by `OJ_CHROME`, starts with a mock keychain and a basic password store so it never asks the OS for its cookie key (on macOS with no keychain under HOME that was a dialog on the person's screen, and `Page.navigate` waited on it), and with a fake audio output, so a cart's sound reaches nothing and a closed browser leaves the OS no audio stream to hold (on macOS a killed Chrome's streams stayed in coreaudiod until a reboot; `run --headed --sound`, the one browser that plays, is asked to quit before any kill), and is driven
over Node's built-in WebSocket, so `ojplay run` and `ojplay test` need Node 22 or
newer, and say so when started on older Node. The package declares no
`engines`: every new OneJS project installs it, and most never run those two. One container fills about four cores under the software rasteriser,
so run one per four cores, and one at a time on Windows, where two at once
ran past a 12 minute cap and four starved a four-core machine outright (key
presses wait for frames, so a slow machine only makes a run longer). The
first Chrome after a reboot can take half a minute to start; `oj` allows it
90 s, and takes its debugging port from `DevToolsActivePort` only once the file holds both its lines, since Chrome creates the file before it writes it and an early read found it empty (`cli/chrome-start.e2e.test.ts` makes that read land every time). A CDP call that goes unanswered for 30 s fails as a hang, except a screenshot, which gets two minutes whoever asks for it, a playtest's own `Page.captureScreenshot` included: a capture waits for the page to draw and costs about eleven of the cart's frames, which on `windows-latest`'s software renderer (no GPU, a 3x phone at 0.7 fps) came to 15 to 26 s. Ctrl-C during `ojplay test` closes its browser before it exits, and a run that fails at any step, Chrome's start and the first page load included, closes it and deletes the profile it made. A caller of `launch()` or `start()` may name a `profile` folder to keep instead, for a cart store that should outlive a run: the page then opens in that profile's own context, headless too (a headless page otherwise opens off the record, where storage lives in memory), its browser is asked to quit before the kill so what the page stored reaches the disk, and nothing removes the folder. `start()` refuses one without a fixed `port`, since a page's storage belongs to its origin. `ojplay login` is login by link: the person opens the link it prints, signed in, and presses Allow, and the token (an agent login: create, edit, push and rebuild, main by fast forward only, 30 days) lands in `~/.onejs-play/token`, or `.oj/token` in the cart where home cannot be written, with git's credential helper for the site pointed at it. `--no-wait` prints the link and exits; `ojplay login --wait <code>` collects that one, and `--wait` alone collects the only one waiting. `ojplay theme add <theme>` gets one of OneJS's themes from onejs.com (`cli/theme.mjs`): its login is onejs.com's own, only gets themes, and is kept apart in `~/.onejs-play/themes.json`, or the project's `Library/OneJS/` where home cannot be written; neither login is ever sent to the other's site. It writes the package's files itself (`cli/unitypackage.mjs`), over an asset with the same GUID wherever the project keeps it, and puts the theme's source in the app's `@packs`. The package's demo code (`Demo~`) lands beside the theme, with no `.meta` files, and `--demo` copies it into the app; the last line printed names the theme's guide. In a cart the pictures go in `art/`, the source beside `index.tsx` and the guide in `.oj/themes/<theme>/`, whose `files.json` says what was put there; `--demo` in an empty folder lays out the demo as a whole cart (`cli/theme-files.mjs`), with `onejs-ui` in its package.json for the types. A file somebody changed stays, in an app or a cart. A cart takes 200 pictures and sounds, so when a theme would bring more, the items, faces and signs that neither the code nor the kit (`kitSigns` in the theme's `theme.json`) names stay out. `OJ_THEMES_SITE` or `--site` points it at another store. `OJ_TOKEN`, a token from the site's tokens page, is used instead when set, by ojplay and by git in a cart ojplay made or pushed first (`clone`, `new` once pushed, `add`): its config holds a helper that reads `OJ_TOKEN` or the login's file when git asks, never the token. `OJ_SITE`
points every command at another origin; `OJ_HOME` moves the cache. `push` and `status` find the cart from the clone's `origin`: a `/c/<sid>.git` URL names it (and an older `/g/<sid>.git` one), and the address bar's `/@handle/name.git` is looked up in the account's own carts, so that form needs the login.

The shared builder has an opt-in `keepNames` option for hosts that match
React component names across preview builds. The command line uses its
ordinary minified output.

## Testing

```bash
npm test          # vitest, including ojplay test over every example (needs Chrome and the network)
npm run test:unit # everything but the *.e2e.test.ts files, which drive Chrome
npm run test:e2e  # just those
npm run typecheck # strict, then strict off as the Play editor compiles oj (tsconfig.loose.json), then src/index.ts under a new cart's ES2020 lib (scripts/typecheck-cart.mjs)
```

`npm test` runs `ojplay test` on every example and CLI fixture, in the CLI's own
headless Chrome against the runtime the site says is live (fetched once into
`~/.onejs-play`). One Chrome is started first, so a cold machine's slow first
start is not charged to a cart. Runs go one per four cores (one on a
four-core CI runner, always one on Windows; `OJ_SWEEP_LIMIT` overrides it),
in CI each of the two Nodes takes every second cart (`OJ_SWEEP_PART=1/2`, `cli/__tests__/sweep-part.ts`), and
a run with no result after three minutes is interrupted and fails with what it
printed. The sweep ends by printing Chrome's start times (median, p90, worst,
against the limit) and the run lengths. Every run draws in software below
normal priority, since at Chrome's own priority SwiftShader took the Windows
runner from everything else and fired the sweep's timers up to 12.4 s late; a
run whose timers fire over 2 s late fails as `starved`, before its exit code
is read, so a lowering that stops working reads as itself. About two and a half minutes on a
four-core runner, five on Windows; `npm run test:unit` skips it while iterating on something else.

CI runs `test:unit` and then `test:e2e` as two steps rather than `npm test`.
Run together, the e2e files' software-rendered Chrome starved the unit workers
on a Windows runner: a worker's report to vitest went unanswered for vitest's
60 s limit, and the run went red with every test passing.

A temp folder comes from `cli/temp.mjs` (`makeTemp`, `tempRoot`), never from
`os.tmpdir()`, and `cli/temp.test.ts` fails on any other. Windows can name the
temp folder in its 8.3 form (`RUNNER~1`), whose `~` reaches a file URL as `%7E`,
and vitest cannot load a script from there; the helper gives the long name.

An example written for the next runtime line, whose API the live runtime does
not have yet, says so in its oj.json: `"runtime": "1.2"` is the oldest line it
runs on (`cli/runtime-line.mjs`). Against an older live runtime the sweep skips
it, names it as waiting for that line, and counts the waits in its last line;
once the line is live it runs again with nothing to change. A sweep in which
every cart waited fails, since it compared nothing.

`pre-setup.ts` installs a permissive `CS` stub, because onejs-react's
`components.tsx` calls `useExtensions(CS.UnityEngine.ImageConversion)` at module
scope. The real container has QuickJSBootstrap installed long before a game
bundle is evaluated, which is also a constraint on the host's `setCode` hot
swap: the bootstrap globals have to survive the soft reset, not just the initial
load.

`color.test.ts` runs a cross-package parity check against onejs-react's
`toWire`, so `Color` and particles keep reading colours the same way.

## Gotchas

**Vectors are references, not structs.** `UnityEngine.Vector2` is a struct, so
`a = b` copies. These are JS classes, so `a = b` aliases and mutating one
mutates the other. Use `clone()` where C# would have copied for you.

**`Mathf` is faithful, including the surprising parts.** `Mathf.Sign(0)` is `1`,
not `0`. `Mathf.Round` is banker's rounding, so `Mathf.Round(0.5)` is `0` and
`Mathf.Round(2.5)` is `2`, unlike `Math.round`.

**The stage's y counts down, and the keyboard's axes count up.** Positions
(the mouse, touches, styles) are y-down screen space, while `wasd()`,
`arrows()` and `axis2D()` give y as +1 for up, as Unity does. Subtract the axis
to move up the screen: `y -= input.keyboard.wasd().y * speed * dt`.

**Key names are Unity's (`W`, `Space`, `LeftArrow`), and DOM `KeyboardEvent.code`
values (`KeyW`, `ArrowLeft`) work too**, on the site and in Unity. Both name the
physical key, so WASD stays the same three-key row on AZERTY. A name that is
neither warns once rather than staying silently up.

**`random` ranges are max-exclusive for both ints and floats**, unlike
`UnityEngine.Random`, which is exclusive for ints and inclusive for floats.

## Follow-ups

- Have onejs-react capture `CS` at module scope, so the container can `delete`
  the globals outright instead of only shadowing them.
- Axis smoothing, as an option on the axis binding rather than a second method.
- `oj.storage`. `oj.audio`, `assetUrl`, `useFrame` and the `oj` namespace object
  were on this list and are all shipped.
- Names on peers. A room reports numbers, and a game that wants "Sam" has to
  invent its own naming. Held back because a name people choose is a moderation
  surface, not because it is hard.
