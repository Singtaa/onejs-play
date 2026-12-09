// The panel of values a visitor changes. Every row is a label, a control, and a
// readout in a fixed-width box, right-aligned, so nothing jitters as it moves.
import { Children, type ReactNode } from "react"
import { View, Text, Slider } from "oj"

export const INK = "#f4efe8"
export const DIM = "#a49d95"
export const FAINT = "#6f6a64"

const LABEL = 64
const READOUT = 40

/** The panel: bottom left, or across the bottom on a phone. A strip lays its rows side by side along the bottom. */
export function Panel({ narrow, strip, children }: { narrow: boolean, strip?: boolean, children: ReactNode }) {
    if (strip) {
        return (
            <View style={{
                position: "absolute", left: 20, right: 20, bottom: 14,
                flexDirection: "row",
                paddingBottom: 8, paddingLeft: 14, paddingRight: 14,
                borderRadius: 14,
                backgroundColor: "#0a0b10c8",
                borderWidth: 1, borderColor: "#ffffff14",
            }}>
                {/* toArray, not map: an empty child such as {narrow && ...} would take a column. */}
                {Children.toArray(children).map((child, i) => (
                    <View key={i} style={{ flexGrow: 1, flexBasis: 0, marginLeft: i === 0 ? 0 : 22 }}>{child}</View>
                ))}
            </View>
        )
    }
    return (
        <View style={{
            position: "absolute",
            left: narrow ? 10 : 20,
            right: narrow ? 10 : undefined,
            bottom: narrow ? 10 : 20,
            width: narrow ? undefined : 340,
            paddingTop: 10, paddingBottom: 12, paddingLeft: 14, paddingRight: 14,
            borderRadius: 14,
            // On a phone the panel covers a good part of the picture, and whatever
            // passes behind it would read as marks on the controls.
            backgroundColor: narrow ? "#0a0b10f0" : "#0a0b10c8",
            borderWidth: 1, borderColor: "#ffffff14",
        }}>
            {children}
        </View>
    )
}

export function Dial({ name, value, low, high, step, digits, onChange, children }: {
    name: string
    value: number
    low: number
    high: number
    step?: number
    digits: number
    onChange: (v: number) => void
    /** Anything that shares the row, after the readout. */
    children?: ReactNode
}) {
    const snap = (v: number) => step ? Math.round(v / step) * step : v
    return (
        <View style={{ flexDirection: "row", alignItems: "center", marginTop: 6 }}>
            <Text style={{ color: DIM, width: LABEL, fontSize: 13, whiteSpace: "nowrap" }}>{name}</Text>
            <Slider value={value} lowValue={low} highValue={high}
                onChange={(e: { value: number }) => onChange(snap(e.value))}
                style={{ flexGrow: 1 }} />
            <Text style={{ color: INK, width: READOUT, marginLeft: 12, fontSize: 13, unityTextAlign: "middle-right", whiteSpace: "nowrap" }}>
                {value.toFixed(digits)}
            </Text>
            {children}
        </View>
    )
}

export function Swatches({ name, colors, chosen, onChoose, children }: {
    name: string
    colors: readonly string[]
    chosen: number
    onChoose: (i: number) => void
    /** Anything that shares the row, pushed to its right end. */
    children?: ReactNode
}) {
    return (
        <View style={{ flexDirection: "row", alignItems: "center", marginTop: 10 }}>
            <Text style={{ color: DIM, width: LABEL, fontSize: 13, whiteSpace: "nowrap" }}>{name}</Text>
            {colors.map((c, i) => (
                <View key={c} onClick={() => onChoose(i)} style={{
                    width: 26, height: 26, marginRight: 12, borderRadius: 13,
                    backgroundColor: c,
                    borderWidth: 2, borderColor: i === chosen ? "#ffffff" : "#00000000",
                }} />
            ))}
            <View style={{ flexGrow: 1 }} />
            {children}
        </View>
    )
}

export function Pill({ label, on, onToggle }: { label: string, on: boolean, onToggle: () => void }) {
    return (
        <View onClick={onToggle} style={{
            paddingLeft: 10, paddingRight: 10, height: 26, marginLeft: 12,
            justifyContent: "center", borderRadius: 13,
            backgroundColor: on ? "#f4efe8" : "#00000000",
            borderWidth: 1, borderColor: on ? "#f4efe8" : "#ffffff40",
        }}>
            <Text style={{ color: on ? "#111111" : DIM, fontSize: 12, whiteSpace: "nowrap" }}>{label}</Text>
        </View>
    )
}

export function Title({ name, line, hint, narrow }: { name: string, line: string, hint: string, narrow: boolean }) {
    return (
        <View pickingMode="Ignore" style={{ position: "absolute", left: narrow ? 16 : 24, top: narrow ? 16 : 22 }}>
            <Text style={{ color: INK, fontSize: narrow ? 22 : 26, unityFontStyleAndWeight: "bold" }}>{name}</Text>
            <Text style={{ color: DIM, fontSize: 13, marginTop: 4 }}>{line}</Text>
            <Text style={{ color: FAINT, fontSize: 12, marginTop: 2 }}>{hint}</Text>
        </View>
    )
}
