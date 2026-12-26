/**
 * One machine's share of the sweep. CI runs the sweep on Node 22 and on Node
 * 24, and which Node starts the browser changes nothing a cart draws, so each
 * takes every second cart: OJ_SWEEP_PART="1/2" and "2/2". Every other one
 * rather than the first half, since the slow fixtures lie together. Unset, as
 * on a developer's machine and before a publish, it is every cart.
 */
export function sweepPart<T>(all: readonly T[], part: string | undefined): T[] {
    if (part === undefined || part === "") return [...all]
    const m = /^([1-9]\d*)\/([1-9]\d*)$/.exec(part)
    if (!m || Number(m[1]) > Number(m[2])) throw new Error(`OJ_SWEEP_PART is "${part}"; it is a part of a whole, such as 1/2`)
    return all.filter((_, i) => i % Number(m[2]) === Number(m[1]) - 1)
}
