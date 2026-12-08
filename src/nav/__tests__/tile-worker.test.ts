import { buildNavTileJob, type NavTileJob } from "../../node"
import type { Vec3 } from "../../models"
import { createWorld } from "../../physics3d/world"

const start: Vec3 = [4, 0, 8]
const goal: Vec3 = [25, 0, 8]
const wall = { at: [8, 1, 8] as Vec3, size: [3, 4, 32] as Vec3 }

async function land() {
    const world = await createWorld()
    const floor = world.box({ at: [16, -0.5, 8], size: [30, 1, 14] })
    const nav = await world.nav({ tile: 16, budget: 0 })
    return { world, floor, nav }
}

/** A worker gets its own view. The original job stays with the world. */
function send(job: NavTileJob) {
    const g = job.geometry
    return structuredClone(job, { transfer: g === null ? [] : [g.verts.buffer, g.tris.buffer] })
}

describe("worker-built navigation tiles", () => {
    it("keeps the old path while building, then matches the synchronous path across tile borders", async () => {
        const { world, nav } = await land()
        const sync = await world.nav({ tile: 16, budget: 0 })
        try {
            const oldPath = nav.path(start, goal)
            expect(oldPath.at(-1)?.[0]).toBeCloseTo(goal[0])
            nav.block(wall)
            sync.block(wall)

            const first = nav.prepareTile()!
            const pending = nav.pending
            expect(pending).toBeGreaterThan(0)
            expect(nav.prepareTile()).toBeNull()
            const built = await buildNavTileJob(send(first))
            expect(nav.path(start, goal)).toEqual(oldPath)
            expect(nav.applyTile(first, built)).toBe(true)
            expect(nav.pending).toBe(pending - 1)

            let next: NavTileJob | null
            while ((next = nav.prepareTile()) !== null) {
                expect(nav.applyTile(next, await buildNavTileJob(send(next)))).toBe(true)
            }
            expect(nav.pending).toBe(0)
            sync.update(Infinity)
            expect(nav.path(start, goal)).toEqual(sync.path(start, goal))
            expect(nav.path(start, goal)).not.toEqual(oldPath)
        } finally {
            world.dispose()
        }
    })

    it("ignores superseded jobs and keeps the old tile when a worker or Detour fails", async () => {
        const { world, nav } = await land()
        try {
            const oldPath = nav.path(start, goal)
            const tiles = nav.tiles
            const block = nav.block(wall)
            const superseded = nav.prepareTile()!
            const bytes = await buildNavTileJob(send(superseded))
            block.remove()
            expect(nav.applyTile(superseded, bytes)).toBe(false)
            expect(nav.path(start, goal)).toEqual(oldPath)
            expect(nav.prepareTile()).toBeNull()

            nav.block(wall)
            const failed = nav.prepareTile()!
            expect(failed).not.toBeNull()
            nav.discardTile(failed)
            expect(nav.applyTile(failed, null)).toBe(false)

            const retry = nav.prepareTile()!
            const badHeader = new Uint8Array(100)
            const header = new DataView(badHeader.buffer)
            header.setInt32(8, retry.x, true)
            header.setInt32(12, retry.z, true)
            expect(nav.applyTile(retry, badHeader)).toBe(false)
            expect(nav.tiles).toBe(tiles)
            const restored = await world.nav({ tile: 16, budget: 0, kept: nav.exportTiles() })
            expect(restored.kept).toEqual({ tiles, why: null })
            expect(restored.path(start, goal)).toEqual(oldPath)
            expect(nav.path(start, goal)).toEqual(oldPath)
            expect(nav.pending).toBeGreaterThan(0)
        } finally {
            world.dispose()
        }
    })

    it("removes an empty tile only when its pending job is applied", async () => {
        const { world, floor, nav } = await land()
        try {
            expect(nav.tiles).toBe(2)
            floor.destroy()
            const empty = nav.prepareTile()!
            expect(await buildNavTileJob(empty)).toBeNull()
            expect(nav.tiles).toBe(2)
            expect(nav.applyTile(empty, null)).toBe(true)
            expect(nav.tiles).toBe(1)
            expect(nav.applyTile(empty, null)).toBe(false)
        } finally {
            world.dispose()
        }
    })
})
