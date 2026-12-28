/** The response header for a cart's second frame, and for a page around the two that is of their site; never for the first. */
export const APART: Readonly<Record<string, string>>

/** What a cart's frame hands `containerBoot` as its `bundle`, for the origin of the page around it: it declares `report` too. */
export function besideFrame(page: string): string

/** The script the page runs, declaring `makeBeside`. */
export const BESIDE_PAGE: string
