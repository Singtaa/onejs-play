/**
 * The nav's public types, the ones oj's index names, in a file of their own:
 * a cart's surface reaches the files the index imports from, so the nav's
 * internals (nav.ts, tiled.ts) stay out of it.
 */

import type { Vec3 } from "../models"

export interface NavOptions {
    /** The walker's radius: how far from a wall its centre keeps. 0.3 by default. */
    radius?: number
    /** Feet to head: the lowest gap it fits under. 1.6 by default. */
    height?: number
    /** The tallest ledge it walks up. 0.4 by default, as a character's. */
    stepHeight?: number
    /** The steepest slope it walks, in degrees. 45 by default. */
    slope?: number
    /** The grid the floor is measured on, in metres. A third of the radius by default; smaller is finer and slower to build. */
    cell?: number
    /**
     * Metres between the points where the floor's height is measured, so a
     * path's corners and `nearest` follow the ground as it rises and falls.
     * Six cells by default, and no finer than about a cell. Larger builds
     * faster and follows small bumps less. A finer `cell` taken for
     * steeper slopes need not measure the height finer too: give this the
     * coarser cell's value.
     */
    floorSample?: number
    /** How far, in metres, the floor's height may stray from the ground before another point is measured. Half a cell by default. */
    floorError?: number
    /** Only bodies on these layers count. Every static, solid body by default. */
    only?: readonly string[]
    /**
     * Metres across a tile. Given, the nav is built in tiles and follows the
     * world: a static body made, destroyed or moved rebuilds the tiles it
     * touches, and `block` and `mark` change the floor without a collider.
     * The cell gives a little so a whole number of them fit a tile. Without
     * it, one navmesh, built once.
     */
    tile?: number
    /** With `tile`: milliseconds a frame the world spends rebuilding stale tiles. 1 by default; 0 leaves it to `nav.update`. */
    budget?: number
}

export interface Nav {
    /**
     * The corners of the shortest way from `from` to `to`, not including
     * `from` and ending at `to`, or as near it as can be reached. Empty when
     * `from` or `to` is nowhere near the walkable floor (`nearest` finds the
     * floor near one); `[to]` when `from` and `to` are one place on it.
     */
    path(from: Vec3, to: Vec3): Vec3[]
    /**
     * The closest point of the walkable floor to `point`, or null when none
     * is within `within` metres. Without `within`, it looks as far as `path`
     * does for its ends: four radii across and two heights up and down.
     * `nearest(p, 0.2) !== null` asks whether p is on the floor.
     */
    nearest(point: Vec3, within?: number): Vec3 | null
    /** The walkable floor as triangles, for drawing: `scene.mesh({ ...nav.polygons(), color: "#3c8" })`. */
    polygons(): { positions: Float32Array, indices: Uint32Array }
    dispose(): void
}

/** Where `block` and `mark` change the floor: a box, turned about y by `yaw` degrees. */
export interface NavBox {
    /** Its middle. */
    at: Vec3
    /** Width, height, depth. */
    size: Vec3
    /** Degrees about y. 0 by default. */
    yaw?: number
}

export interface NavMarkOptions extends NavBox {
    /** The area's name, which `path`'s `cost` and `avoid` refer to. Up to 15 names a nav. */
    area: string
}

/** A block or a mark, until removed. */
export interface NavMark {
    readonly alive: boolean
    remove(): void
}

export interface PathOptions {
    /** How much a metre across each named area costs, against 1 for plain floor: 0.5 is a road, 3 is mud. */
    cost?: Readonly<Record<string, number>>
    /** Areas never crossed. */
    avoid?: readonly string[]
}

export interface TiledNav extends Nav {
    path(from: Vec3, to: Vec3, options?: PathOptions): Vec3[]
    /** Nobody walks here, collider or not. Its tiles rebuild with the world's. */
    block(box: NavBox): NavMark
    /** Floor here is `area`, which a path can cost or avoid. */
    mark(options: NavMarkOptions): NavMark
    /**
     * Rebuilds stale tiles, a tile at a time, starting another while less
     * than `ms` milliseconds have passed, and returns how many are still
     * stale. Any `ms` above 0 builds at least one. The world calls it after each
     * frame with the nav's `budget`; call it to catch up sooner, or with
     * `budget: 0` to keep the timing yours. Given `near`, the tiles nearest
     * that point across the ground are built first, so the floor where a
     * game is about to walk comes before the floor far off.
     */
    update(ms?: number, near?: Vec3): number
    /**
     * Whether the floor under `box` is built as the world stands now: no
     * tile beneath it waits to be rebuilt. Only its ground plan counts, at
     * and size across and its yaw; its height does not. A founding can wait
     * on it before its walkers ask for paths.
     */
    ready(box: NavBox): boolean
    /** Tiles waiting to be rebuilt. */
    readonly pending: number
    /** Tiles built. */
    readonly tiles: number
    /** Tile edge, metres. */
    readonly tileSize: number
    /**
     * The tiles as built now, to be given back as `kept` to a nav made
     * later over the same world: a server's restart reads its navmesh back
     * instead of building it. Each tile carries a hash of what it was built
     * from, so a later nav keeps only the tiles its world still matches.
     */
    exportTiles(): Uint8Array
    /** What became of `kept`: how many tiles were taken in, or why none were. Null when none was given. */
    readonly kept: KeptTiles | null
    /**
     * The floor a walker standing at `from` can get to on this nav: ask it whether a point is on that floor, height
     * and all, and for the nearest point on that floor to any place. It follows the nav: when tiles are built or
     * dropped it finds that floor again the next time it is asked. Null when `from` is not on the floor, as `on` measures it.
     */
    reach(from: Vec3): NavReach | null
}

/** The floor reached from one place (TiledNav.reach). */
export interface NavReach {
    /** Its polygons, as the nav stands now. */
    readonly polygons: number
    /** Whether there is floor of it under or beside `point`: within four radii across and one walker's height up or down. */
    on(point: Vec3): boolean
    /** The point of it nearest `point`, or null if none is within `within` metres (any distance when absent). */
    nearest(point: Vec3, within?: number): Vec3 | null
}

/** A tiled nav's options. */
export interface TiledNavOptions extends NavOptions {
    /** Tile edge, metres. */
    tile: number
    /**
     * Tiles from `exportTiles`. The nav takes them in as built and builds
     * nothing when made: add the marks and blocks the world had, then
     * `update(Infinity)`. Each tile whose bodies, marks and blocks hash as
     * they did when it was built stays as it is; any other is built again.
     * Kept tiles made with other settings are refused whole, and the nav
     * builds every tile, as it would with none.
     */
    kept?: Uint8Array
    /**
     * Build nothing when made: `world.nav` resolves at once, and the tiles
     * are built a `budget` at a time after each frame (or by your `update`
     * calls), with `pending` counting down. For a world made a large piece
     * at a time on a server, where one long build is a stalled tick.
     */
    later?: boolean
}

/** The answer to `kept`. */
export interface KeptTiles {
    /** Tiles taken in. Those the world no longer matches are built again at the next update. */
    tiles: number
    /** Why none were taken, or null. */
    why: string | null
}
