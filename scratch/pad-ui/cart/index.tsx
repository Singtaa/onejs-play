import { useState } from "react"
import { Button, Text, View, input, mount, useFrame } from "oj"

const g = globalThis as any
/** What the check reads: the focused button, every press and Cancel, and what input.gamepad says now. */
const seen = g.padUi = { ready: false, focus: "", clicks: [] as string[], submits: [] as string[], cancels: 0, moves: [] as string[], pad: null as null | object }

function App() {
    const [last, setLast] = useState("")
    useFrame(() => {
        const pad = input.gamepad
        seen.pad = pad ? { x: pad.leftStick.x, a: pad.isButtonDown("A") } : null
        seen.ready = true
    })
    const button = (name: string) => <Button key={name} text={name} autoFocus={name === "a1"} style={{ width: 160, height: 60, fontSize: 24 }}
        onFocus={() => { seen.focus = name }} onNavigationSubmit={() => { seen.submits.push(name) }} onClick={() => { seen.clicks.push(name); setLast(name) }} />
    return <View style={{ flexGrow: 1 }} onNavigationCancel={() => { seen.cancels++ }} onNavigationMove={(e: any) => { seen.moves.push(e.direction) }}>
        {["a", "b"].map((row) => <View key={row} style={{ flexDirection: "row" }}>{["1", "2", "3"].map((n) => button(row + n))}</View>)}
        <Text text={`pressed ${last}`} style={{ fontSize: 24 }} />
    </View>
}

mount(<App />)
