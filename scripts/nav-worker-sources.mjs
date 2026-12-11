// The hash of the tile worker's sources, each by its path from the package root and its bytes (build-nav-worker.mjs and its test).
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"

/** @param {string} root @param {string[]} inputs esbuild's metafile inputs, relative to the working directory */
export function sourcesHash(root, inputs) {
    const h = createHash("sha256")
    const files = inputs.map((f) => path.resolve(f)).map((f) => [path.relative(root, f).split(path.sep).join("/"), f]).sort((a, b) => a[0] < b[0] ? -1 : 1)
    for (const [rel, abs] of files) {
        h.update(rel + "\0")
        h.update(fs.readFileSync(abs, "utf8").replace(/\r\n/g, "\n"))
        h.update("\0")
    }
    return h.digest("hex")
}
