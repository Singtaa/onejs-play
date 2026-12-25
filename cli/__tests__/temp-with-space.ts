import fs from "node:fs"
import { makeTemp } from "../temp.mjs"

/**
 * Every test's temp folder is inside one with a space in its name, so each
 * command is tried in a folder like "Cheese Wheel". `ojplay typecheck` failed
 * in one on Windows (25 Dec 2026), and no test had ever used such a folder.
 */
export default function setup() {
    const root = makeTemp("Cheese Wheel ")
    // Node takes the temp folder from TMPDIR on macOS and Linux, and from TEMP, then TMP, on Windows.
    for (const name of ["TMPDIR", "TEMP", "TMP"]) process.env[name] = root
    return () => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
