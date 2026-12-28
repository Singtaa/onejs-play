import { afterEach, expect, it, vi } from "vitest"
import fs from "node:fs"
import path from "node:path"
import { keepWhole } from "./local.mjs"
import { makeTemp } from "./temp.mjs"

afterEach(() => vi.restoreAllMocks())
const text = (file: string) => fs.readFileSync(file, "utf8")

it("never takes what another process is still writing", () => {
    const file = path.join(makeTemp("ojplay-keep-"), "PlayContainer.wasm")
    const rename = fs.renameSync
    // The other process has written half when this one's file goes to its place.
    vi.spyOn(fs, "renameSync").mockImplementationOnce((from, to) => {
        keepWhole(file, "ha")
        rename(from, to)
    }).mockImplementationOnce(() => {})
    keepWhole(file, "whole")
    expect(text(file)).toBe("whole")
})

it("takes the other process's file when it may not be replaced, and says so when there is none", () => {
    const dir = makeTemp("ojplay-keep-"), file = path.join(dir, "PlayContainer.data")
    const refused = () => { throw Object.assign(new Error("EPERM"), { code: "EPERM" }) }
    vi.spyOn(fs, "renameSync").mockImplementation(refused)
    expect(() => keepWhole(file, "mine")).toThrow("EPERM")
    expect(fs.readdirSync(dir)).toEqual([])
    fs.writeFileSync(file, "theirs")
    keepWhole(file, "mine")
    expect(text(file)).toBe("theirs")
    expect(fs.readdirSync(dir)).toEqual(["PlayContainer.data"])
})
