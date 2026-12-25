import { describe, expect, it } from "vitest"
import { describeRowProblems, rowProblemsExpression } from "./rows.mjs"

/*
 * The row check on a stand-in for the page's element tree. It once failed five
 * of the seven theme demos on rows with no control in them: badges on a slot's
 * corners, a price under a name, cards raised in a hand (25 Dec 2026). The two
 * faults it was written for, both Arcane Portal's, must stay red.
 */

type Box = { x: number, y: number, w: number, h: number }
type Extra = { type?: string, cls?: string, text?: string, style?: Record<string, unknown>, kids?: ReturnType<typeof el>[] }

const RESOLVED = { display: 0, position: 0, alignSelf: 0, alignItems: 0, flexDirection: 0, unityTextAlign: 0,
    borderTopWidth: 0, borderBottomWidth: 0, borderLeftWidth: 0, borderRightWidth: 0,
    paddingTop: 0, paddingBottom: 0, paddingLeft: 0, paddingRight: 0 }

/** An element at a box; a text's ink is 10px a letter. */
function el({ x, y, w, h }: Box, { type = "VisualElement", cls = "", text = "", style = {}, kids = [] }: Extra = {}) {
    return {
        name: "", text,
        hierarchy: { childCount: kids.length, ElementAt: (i: number): unknown => kids[i] },
        GetType: () => ({ Name: type }),
        ClassListContains: (c: string) => c === cls,
        MeasureTextSize: (t: string) => ({ x: t.length * 10, y: h }),
        resolvedStyle: { ...RESOLVED, ...style },
        worldBound: { x, y, width: w, height: h, xMax: x + w, yMax: y + h, center: { x: x + w / 2, y: y + h / 2 } },
    }
}

const row = (kids: ReturnType<typeof el>[], h = 40) => el({ x: 0, y: 0, w: 400, h }, { style: { flexDirection: 2, alignItems: 2 }, kids })
const text = (box: Box, words: string, style = {}) => el(box, { type: "TextElement", text: words, style })
/** A slider in a 20px box centred in the row, its track `off` pixels from that centre. */
const slider = (x: number, off = 0, style = {}, y = 10) => el({ x, y, w: 100, h: 20 }, { type: "Slider", style,
    kids: [el({ x, y: y + 8 + off, w: 100, h: 4 }, { cls: "unity-base-slider__tracker" })] })

function check(root: ReturnType<typeof el>) {
    const CS = { UnityEngine: { UIElements: { VisualElement: { MeasureMode: { Undefined: 0 } } } } }
    return JSON.parse(new Function("globalThis", "CS", `return ${rowProblemsExpression()}`)({ __root: root }, CS))
}

describe("rows", () => {
    it("fails a slider whose track sits below the label beside it", () => {
        const found = check(row([text({ x: 0, y: 10, w: 50, h: 20 }, "speed"), slider(80, 8)]))
        expect(found).toMatchObject([{ row: "root", kind: "misaligned", spread: 8 }])
        expect(describeRowProblems(found)).toEqual(["row root spread 8px: Slider tracker +8px"])
    })

    it("fails a value pressed against the end of a track", () => {
        const found = check(row([slider(0), text({ x: 102, y: 10, w: 60, h: 20 }, "0.94")]))
        expect(describeRowProblems(found)).toEqual(["row root crowded: Slider to TextElement 2px"])
    })

    it("fails a control out of line in a row that also holds a badge", () => {
        const badge = el({ x: 390, y: -5, w: 10, h: 10 }, { style: { position: 1 } })
        expect(check(row([text({ x: 0, y: 10, w: 50, h: 20 }, "speed"), slider(80, 8), badge]))).toHaveLength(1)
    })

    it("passes a control in line", () => {
        expect(check(row([text({ x: 0, y: 10, w: 50, h: 20 }, "speed"), slider(80)]))).toEqual([])
    })

    it("leaves boxes and texts where the design put them", () => {
        const card = (x: number, y: number) => el({ x, y, w: 60, h: 30 })
        expect(check(row([card(0, 0), card(70, 14), text({ x: 140, y: 25, w: 50, h: 20 }, "12 g")]))).toEqual([])
    })

    it("leaves a badge over a control's corner", () => {
        const badge = el({ x: 95, y: 0, w: 10, h: 10 }, { style: { position: 1 } })
        expect(check(row([slider(0), badge]))).toEqual([])
    })

    it("leaves a control that asked for a line of its own", () => {
        expect(check(row([text({ x: 0, y: 10, w: 50, h: 20 }, "speed"), slider(80, 0, { alignSelf: 1 }, 0)]))).toEqual([])
    })

    it("leaves controls that wrapped onto lines of their own", () => {
        expect(check(row([slider(0, 0, {}, 0), slider(0, 0, {}, 30)], 50))).toEqual([])
    })

    it("still finds a crowded pair on the second line of a wrapped row", () => {
        const found = check(row([slider(0, 0, {}, 0), slider(0, 0, {}, 30), text({ x: 102, y: 30, w: 60, h: 20 }, "0.94")], 50))
        expect(describeRowProblems(found)).toEqual(["row root crowded: Slider to TextElement 2px"])
    })
})
