import { Button, type ButtonProps } from "onejs-react"

export interface LinkProps {
    /** A cart address such as "@learn/mix-a-sunset". */
    to: string
    /** Open this source file in the editor. */
    file?: string
    /** Open the game page instead of the editor. */
    page?: boolean
    children: string
    style?: ButtonProps["style"]
}

type CartDestination = Pick<LinkProps, "to" | "file" | "page">

/** Opens an OJPlay cart in the same tab when the player presses the link. */
export function Link({ to, file, page, children, style }: LinkProps) {
    const open = (globalThis as { __ojCartLink?: (target: CartDestination) => void }).__ojCartLink
    return <Button text={children} disabled={typeof open !== "function"}
        style={{ alignSelf: "flex-start", marginTop: 6, minHeight: 44, ...style }}
        onClick={() => open?.({ to, file: page ? undefined : file, page })} />
}
