export interface ContainerBootOptions {
    /** URL prefix of the container's files, no trailing slash. */
    runtime: string
    /** What `__ojPlay.load` is handed beside the source. */
    manifest: object
    /** JS declaring `function bundle()`, resolving to the game's source text, or to null for a container with no game in it. */
    bundle: string
    /** JS declaring `function report(type, payload)`: "ready" with `ms`, "empty" with nothing, or "error" with `message`. */
    report: string
    /** JS declaring `const lightHost`: the LightHost the container hears each named bake through. None by default. */
    light?: string
}

/** The boot script both the sandbox document and `ojplay run` inline. */
export function containerBoot(options: ContainerBootOptions): string
