/** Response headers that give a cart's frame a thread of its own. */
export const APART: Readonly<Record<string, string>>

/** The script a cart's frame runs before the boot, declaring its `bundle` and `report`. `host` is the page's origin. */
export function besideFrame(options: { host: string }): string

/** The script the page runs, declaring `makeBeside`. */
export const BESIDE_PAGE: string
