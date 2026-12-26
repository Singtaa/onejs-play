/**
 * Maths that comes out the same to the last bit wherever it runs.
 *
 * JavaScript leaves the rounding of `Math.sin` and its family to the engine, `**` included, so Chrome, Safari,
 * Firefox and OneJS's QuickJS may each give another last digit. That is nothing in a picture, and everything in a
 * game that has to go the same way twice: a replay, a ghost, a run checked against its moves, two players each
 * working out the same world. A last digit at a table's edge is a ball that falls the other way.
 *
 * Here everything is made of + - * / and `Math.sqrt`, which every engine has to round alike. The sums are
 * fdlibm's (Sun Microsystems, 1993), within a digit or two in the last place of the true value. `random` seeded
 * and `physics3d` go the same way everywhere already; `Math.abs`, `floor`, `round`, `min` and `max` always did.
 */

const PI = Math.PI, HALF = PI / 2, TAU = PI * 2
const PIO2_HI = 1.57079632673412561417, PIO2_LO = 6.07710050650619224932e-11

function sinNear(x: number): number {
    const z = x * x
    return x + x * z * (-1.66666666666666324348e-1 + z * (8.33333333332248946124e-3 + z * (-1.98412698298579493134e-4
        + z * (2.75573137070700676789e-6 + z * (-2.50507602534068634195e-8 + z * 1.58969099521155010221e-10)))))
}

function cosNear(x: number): number {
    const z = x * x
    const r = z * (4.16666666666666019037e-2 + z * (-1.38888888888741095749e-3 + z * (2.48015872894767294178e-5
        + z * (-2.75573143513906633035e-7 + z * (2.08757232129817482790e-9 + z * -1.13596475577881948265e-11)))))
    const half = 0.5 * z, w = 1 - half
    return w + ((1 - w - half) + z * r)
}

/** sin(x + quarters of a turn), brought within an eighth of a turn of 0 first. */
function turned(x: number, quarters: number): number {
    if (!Number.isFinite(x)) return NaN
    // A remainder is exact, so an angle that has gone round for hours still agrees everywhere.
    if (x > 1e5 || x < -1e5) x %= TAU
    const n = Math.round(x / HALF)
    const near = x - n * PIO2_HI - n * PIO2_LO
    const quarter = (n + quarters) & 3
    const v = quarter & 1 ? cosNear(near) : sinNear(near)
    return quarter & 2 ? -v : v
}

const sin = (x: number): number => x === 0 ? x : turned(x, 0)
const cos = (x: number): number => turned(x, 1)
const tan = (x: number): number => sin(x) / cos(x)

const ATAN = [3.33333333333329318027e-1, -1.99999999998764832476e-1, 1.42857142725034663711e-1, -1.11111104054623557880e-1,
    9.09088713343650656196e-2, -7.69187620504482999495e-2, 6.66107313738753120669e-2, -5.83357013379057348645e-2,
    4.97687799461593236017e-2, -3.65315727442169155270e-2, 1.62858201153657823623e-2]
const QUARTER_LO = 3.06161699786838301793e-17, HALF_LO = 6.12323399573676603587e-17

function atan(x: number): number {
    if (x !== x || x === 0) return x
    const a = x < 0 ? -x : x
    let near = a, hi = 0, lo = 0
    // The sum is short near 0, so the rest of the way is an angle that is known.
    if (a > 2.4375) { near = -1 / a; hi = HALF; lo = HALF_LO }
    else if (a > 0.4375) { near = (a - 1) / (a + 1); hi = PI / 4; lo = QUARTER_LO }
    const z = near * near
    let sum = 0
    for (let i = ATAN.length - 1; i >= 0; i--) sum = z * (ATAN[i] + sum)
    const v = hi - ((near * sum - lo) - near)
    return x < 0 ? -v : v
}

function atan2(y: number, x: number): number {
    if (x !== x || y !== y) return NaN
    const back = x < 0 || Object.is(x, -0), down = y < 0 || Object.is(y, -0)
    let v: number
    if (y === 0) v = 0
    else if (x === 0) v = HALF
    else if (Math.abs(x) === Infinity) v = Math.abs(y) === Infinity ? PI / 4 : 0
    else v = atan(Math.abs(y / x))
    if (back) v = PI - v
    return down ? -v : v
}

const asin = (x: number): number => x === 0 ? x : x > 1 || x < -1 ? NaN : atan2(x, Math.sqrt((1 - x) * (1 + x)))
const acos = (x: number): number => x > 1 || x < -1 ? NaN : 2 * atan2(Math.sqrt(1 - x), Math.sqrt(1 + x))

function hypot(...sides: number[]): number {
    let sum = 0
    for (const side of sides) sum += side * side
    return Math.sqrt(sum)
}

const LN2_HI = 6.93147180369123816490e-1, LN2_LO = 1.90821492927058770002e-10

const BIG = 1.0715086071862673e301 // 2 to the 1000th

/** x times 2 to a whole power, without asking for a power. */
function scaled(x: number, power: number): number {
    for (; power > 1000; power -= 1000) x *= BIG
    for (; power < -1000; power += 1000) x /= BIG
    let by = 1
    for (let p = Math.abs(power), square = power < 0 ? 0.5 : 2; p > 0; p >>= 1, square *= square) if (p & 1) by *= square
    return x * by
}

function exp(x: number): number {
    if (x !== x) return x
    if (x > 709.782712893384) return Infinity
    if (x < -745.1332191019411) return 0
    const n = Math.round(x / (LN2_HI + LN2_LO))
    const hi = x - n * LN2_HI, lo = n * LN2_LO, near = hi - lo, z = near * near
    const c = near - z * (1.66666666666666019037e-1 + z * (-2.77777777770155933842e-3 + z * (6.61375632143793436117e-5
        + z * (-1.65339022054652515390e-6 + z * 4.13813679705723846039e-8))))
    return scaled(1 - ((lo - near * c / (2 - c)) - hi), n)
}

function log(x: number): number {
    if (x !== x || x < 0) return NaN
    if (x === 0) return -Infinity
    if (x === Infinity) return x
    // Halved or doubled until it stands near 1. Both are exact.
    let n = 0
    while (x >= 4294967296) { x /= 4294967296; n += 32 }
    while (x < 1 / 4294967296) { x *= 4294967296; n -= 32 }
    while (x > Math.SQRT2) { x /= 2; n++ }
    while (x < Math.SQRT1_2) { x *= 2; n-- }
    const f = x - 1, s = f / (2 + f), z = s * s, half = 0.5 * f * f
    const r = z * (6.666666666666735130e-1 + z * (3.999999999940941908e-1 + z * (2.857142874366239149e-1 + z * (2.222219843214978396e-1
        + z * (1.818357216161805012e-1 + z * (1.531383769920937332e-1 + z * 1.479819860511658591e-1))))))
    return n * LN2_HI - ((half - (s * (half + r) + n * LN2_LO)) - f)
}

/** A whole power up to 1024 is multiplied out. Any other goes through a logarithm, and is good to about twelve digits. */
function pow(x: number, y: number): number {
    if (y === 0) return 1
    if (Number.isInteger(y) && y <= 1024 && y >= -1024) {
        let v = 1
        for (let p = Math.abs(y), square = x; p > 0; p >>= 1, square *= square) if (p & 1) v *= square
        return y < 0 ? 1 / v : v
    }
    if (y === 0.5) return Math.sqrt(x)
    if (x < 0) return Number.isInteger(y) ? (y % 2 === 0 ? 1 : -1) * exp(y * log(-x)) : NaN
    return exp(y * log(x))
}

/** `Math`'s functions, in radians, with the same last digit in every browser and in Unity. */
export const exact = { sin, cos, tan, asin, acos, atan, atan2, hypot, exp, log, pow }
