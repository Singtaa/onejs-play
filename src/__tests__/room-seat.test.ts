import { describe, it, expect, afterEach, vi } from "vitest"
import { SEAT_WAIT_MS, letSeatGo, takeSeat } from "../room"

/**
 * A live edit unmounts every useRoom and mounts the new code's a few hundred
 * milliseconds later. The seat waits for it, so the player keeps their id and
 * name and the room hears no leave and no join (Tumble lesson 8, 8 Dec 2026).
 */

afterEach(() => {
    vi.useRealTimers()
})

/** A socket as letSeatGo sees one: its state, its handlers and whether it was closed. */
function socket(readyState = 1) {
    const fake = {
        readyState,
        closes: 0,
        onmessage: (() => {}) as unknown,
        onopen: (() => {}) as unknown,
        onerror: (() => {}) as unknown,
        onclose: (() => {}) as unknown,
        close() { fake.closes++ },
    }
    return fake
}

const asSocket = (s: ReturnType<typeof socket>) => s as unknown as WebSocket

describe("a seat let go of", () => {
    it("is taken back, socket still open, by a hook for the same room inside the wait", () => {
        vi.useFakeTimers()
        const ws = socket()
        letSeatGo("room:a", { seat: "s1", joined: "q.ffa.3", socket: asSocket(ws) })
        vi.advanceTimersByTime(SEAT_WAIT_MS - 1)
        const taken = takeSeat("room:a")
        expect(taken).toEqual({ seat: "s1", joined: "q.ffa.3", socket: ws })
        vi.advanceTimersByTime(SEAT_WAIT_MS * 2)
        expect(ws.closes).toBe(0)
    })

    it("stops answering the hook that let it go", () => {
        const ws = socket()
        letSeatGo("room:b", { seat: "s1", joined: "", socket: asSocket(ws) })
        expect([ws.onmessage, ws.onopen, ws.onerror, ws.onclose]).toEqual([null, null, null, null])
        takeSeat("room:b")
    })

    it("closes its socket once the wait is over, and is not there to take", () => {
        vi.useFakeTimers()
        const ws = socket()
        letSeatGo("room:c", { seat: "s1", joined: "", socket: asSocket(ws) })
        vi.advanceTimersByTime(SEAT_WAIT_MS)
        expect(ws.closes).toBe(1)
        expect(takeSeat("room:c")).toBeNull()
    })

    it("belongs to its own room", () => {
        letSeatGo("room:d", { seat: "s1", joined: "", socket: null })
        expect(takeSeat("room:e")).toBeNull()
        expect(takeSeat("room:d")?.seat).toBe("s1")
    })

    it("goes to one hook each, oldest first", () => {
        letSeatGo("room:f", { seat: "s1", joined: "", socket: null })
        letSeatGo("room:f", { seat: "s2", joined: "", socket: null })
        expect(takeSeat("room:f")?.seat).toBe("s1")
        expect(takeSeat("room:f")?.seat).toBe("s2")
        expect(takeSeat("room:f")).toBeNull()
    })

    it("closes a socket still connecting at once, keeping only the seat", () => {
        // Reaching the room after the hook that takes the seat, it would take
        // the seat back and close the newer socket.
        const ws = socket(0)
        letSeatGo("room:g", { seat: "s1", joined: "", socket: asSocket(ws) })
        expect(ws.closes).toBe(1)
        expect(takeSeat("room:g")).toEqual({ seat: "s1", joined: "", socket: null })
    })
})
