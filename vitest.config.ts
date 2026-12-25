import { defineConfig } from "vitest/config"
import fs from "node:fs"
import path from "node:path"

/**
 * vitest's loader looks for a script imported by its file URL under the URL's
 * own spelling, %20 and all. Node decodes it, and tests run in a folder with a
 * space in its name (cli/__tests__/temp-with-space.ts).
 */
const fileUrlsWithSpaces = {
    name: "file-urls-with-spaces",
    enforce: "pre" as const,
    resolveId(id: string) {
        if (!id.includes("%20")) return null
        const file = id.replaceAll("%20", " ")
        return fs.existsSync(file) ? file : null
    },
}

export default defineConfig({
    plugins: [fileUrlsWithSpaces],
    // onejs-unity's input module pulls in React hooks, and React is an optional
    // peer dep there, so it has to resolve to this package's copy.
    resolve: {
        alias: { react: path.resolve(import.meta.dirname, "node_modules/react") },
    },
    test: {
        globals: true,
        environment: "node",
        // The build tests run whole esbuild builds, and the first in a file pays for
        // esbuild starting: 6.2 to 6.4 s on the Windows runner (5 Oct 2026), past
        // the default of 5 s. A test that needs longer still sets its own.
        testTimeout: 30_000,
        globalSetup: ["./cli/__tests__/temp-with-space.ts"],
        setupFiles: ["./src/__tests__/pre-setup.ts"],
        include: ["src/**/*.test.ts", "src/**/*.test.tsx", "examples/**/*.test.ts", "cli/**/*.test.ts", "build/**/*.test.ts"],
        coverage: {
            provider: "v8",
            include: ["src/**/*.ts", "src/**/*.tsx"],
            exclude: ["src/**/*.test.ts", "src/__tests__/**"],
        },
    },
})
