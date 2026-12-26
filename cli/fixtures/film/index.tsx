import { useRef, useState } from "react"
import { mount, View, useFrame, useSound, input } from "oj"

// Every picture says which frame of the cart it is: twelve stripes, one for each bit, white for a 1. A tick is played
// in every 30th frame, and a thirteenth stripe is white while a key is down. film.e2e.test.ts reads all of it back out
// of the video that `ojplay film` makes.
const BITS = 12

function Film() {
    const tick = useSound("tick.wav")
    const count = useRef(0)
    const [seen, setSeen] = useState({ frame: 0, down: false })
    useFrame(() => {
        const frame = ++count.current
        if (frame % 30 === 0) tick?.play()
        setSeen({ frame, down: input.keyboard.isKeyDown("Space") })
    })
    const stripe = (white: boolean, key: number) => <View key={key} style={{ flexGrow: 1, height: "100%", backgroundColor: white ? "#ffffff" : "#000000" }} />
    return (
        <View style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, flexDirection: "row" }}>
            {Array.from({ length: BITS }, (_, i) => stripe((seen.frame >> i & 1) === 1, i))}
            {stripe(seen.down, BITS)}
        </View>
    )
}

mount(<Film />)
