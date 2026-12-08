import { Button, type ButtonProps } from "onejs-react"

type CartDestination = {
    /** A cart address such as "@learn/mix-a-sunset". */
    to: string
    /** Open this source file in the editor. */
    file?: string
    /** Open the game page instead of the editor. */
    page?: boolean
}

type FileDestination = {
    to?: never
    /** Open an editable file in the current cart's editor. */
    file: string
    page?: never
}

export type LinkProps = (CartDestination | FileDestination) & {
    children: string
    style?: ButtonProps["style"]
}

type CartLinkHost = ((target: { to?: string; file?: string; page?: boolean }) => void) & {
    opensFile?: boolean
}

/** Opens an OJPlay cart or a file in the current cart's editor. */
export function Link({ to, file, page, children, style }: LinkProps) {
    const open = (globalThis as { __ojCartLink?: CartLinkHost }).__ojCartLink
    const enabled = typeof open === "function" && (to !== undefined || open.opensFile === true)
    return <Button text={children} disabled={!enabled}
        style={{ alignSelf: "flex-start", marginTop: 6, minHeight: 44, ...style }}
        onClick={enabled ? () => open({ to, file: page ? undefined : file, page }) : undefined} />
}
