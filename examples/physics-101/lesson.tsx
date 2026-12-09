// The lesson card: what to change, and once it is changed, what that did.
//
// A save remounts the cart, so the card notices an edit by comparing what the
// watched code says now with what it said on the first run, kept for the tab.
import { useEffect, useState } from "react"
import { View, Text, Link } from "oj"

export interface Next {
    /** A cart address such as "@learn/neural-net-101". */
    to: string
    title: string
}

/** Whether `watched` differs from what it was the first time this tab ran the cart. */
export function useEdited(key: string, watched: unknown): boolean {
    const [edited, setEdited] = useState(false)
    useEffect(() => {
        const now = JSON.stringify(watched)
        try {
            const before = sessionStorage.getItem(key)
            if (before === null) sessionStorage.setItem(key, now)
            else setEdited(before !== now)
        } catch {
            // A sandbox without storage still plays; the card just keeps asking.
        }
        // Once, on mount: a save remounts the cart, which is when to look again.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])
    return edited
}

export function LessonCard({ course, title, ask, done, edited, next, narrow }: {
    course: string, title: string, ask: string, done: string, edited: boolean, next: Next | null, narrow: boolean,
}) {
    const placed = narrow ? { left: 12, right: 12, bottom: 12 } : { left: 24, bottom: 24, width: 400 }
    return (
        <View style={{ position: "absolute", ...placed, backgroundColor: "rgba(8, 10, 20, 0.86)", borderRadius: 12, padding: 16 }}>
            <Text style={{ color: "#ffc46b", fontSize: 12, letterSpacing: 1 }}>{course}</Text>
            <Text style={{ color: "#f4f6fb", fontSize: narrow ? 20 : 22, unityFontStyleAndWeight: "bold", marginTop: 2 }}>{title}</Text>
            <Text style={{ color: "#dfe4ee", fontSize: 15, marginTop: 8, whiteSpace: "normal" }}>{edited ? done : ask}</Text>
            {/* Link ships from runtime 1.13; on an older container (staging's 1.12) the card goes without it. */}
            {edited && next && typeof Link === "function" && (
                <Link to={next.to} page
                    style={{ marginTop: 12, paddingLeft: 14, paddingRight: 14, backgroundColor: "#3a2f63", color: "#f4f6fb", borderRadius: 8 }}>
                    {`Next: ${next.title}`}
                </Link>
            )}
        </View>
    )
}
