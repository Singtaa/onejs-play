/**
 * The host-facing half of ojplay.
 *
 * Nothing here is game API. The container imports this to stand a game up:
 * shadow the runtime's globals, evaluate the bundle, and feed input. Games
 * import "oj" (the package root) and never see any of it, which is the same
 * split react and react-dom draw.
 *
 *     import { evaluateBundle, createContainerInput } from "ojplay/container"
 *     import { setInputBackend } from "onejs-unity/input"
 */

export { evaluateBundle, snapshotGlobals, removeAddedGlobals, SHADOWED_GLOBALS, INJECTED_GLOBALS } from "./sandbox"
export type { EvaluateBundleOptions } from "./sandbox"

export { createCartSheets } from "./cart-sheets"
export type { CartSheets } from "./cart-sheets"

export { createRuntime, getCurrentRuntime, FIRST_DRAW_CAP } from "./runtime"
export { setWasmModule, setWasmBase } from "./wasm"
export { setAssetBase, getAssetBase } from "./asset"
export { resetTheme, THEME_USS } from "./theme"
export { setPlayContext, getPlayContext, playContextFrom } from "./play"
export type { PlayContext } from "./play"
export { cartIdentity } from "./store"
export type { CartIdentity } from "./store"
export { setLightHost, bakeAgain } from "./light/host"
export type { BakedLight, BakeEnd, LightHost } from "./light/host"
export type { OjRuntime, ContainerRuntime, RuntimeOptions, TimeState } from "./runtime"

export { createContainerInput } from "./input"
export type { ContainerInput, InputSink, PointerLockHost } from "./input"

export { tapInput, giveInput, Missed } from "./beside"
export type { FrameRun, InputCall, InputTap, Left } from "./beside"

export { createDomInputAdapter, hasDom } from "./adapter"
export type { DomInputOptions } from "./adapter"
