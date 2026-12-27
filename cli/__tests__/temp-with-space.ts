import fs from "node:fs"
import path from "node:path"
import { makeTemp } from "../temp.mjs"

/**
 * Every test's temp folder is inside one with a space in its name, so each
 * command is tried in a folder like "Cheese Wheel". `ojplay typecheck` failed
 * in one on Windows (25 Dec 2026), and no test had ever used such a folder.
 *
 * git copies the folder in GIT_TEMPLATE_DIR into each repository it makes, and
 * with it the mark `made-by-test`: the cleaner on our machines deletes a marked
 * repository that a killed run left. The folder replaces git's own template, so
 * it has an empty info/exclude too.
 */
export default function setup() {
    const root = makeTemp("Cheese Wheel ")
    // Node takes the temp folder from TMPDIR on macOS and Linux, and from TEMP, then TMP, on Windows.
    for (const name of ["TMPDIR", "TEMP", "TMP"]) process.env[name] = root
    const template = path.join(root, "git-template")
    fs.mkdirSync(path.join(template, "info"), { recursive: true })
    for (const file of ["made-by-test", "info/exclude"]) fs.writeFileSync(path.join(template, file), "")
    process.env.GIT_TEMPLATE_DIR = template
    return () => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
