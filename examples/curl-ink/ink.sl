// Curl Ink: dye carried through a flow that is never solved for.
//
// The velocity is the curl of a noise field, v = (dpsi/dy, -dpsi/dx), which
// has no divergence by construction: nothing piles up and nothing empties,
// so it swirls like an incompressible fluid with no pressure solve at all
// (Bridson, Hourihan and Nordenstam, "Curl-Noise for Procedural Fluid Flow",
// SIGGRAPH 2007). The dye moves by semi-Lagrangian advection: each pixel looks
// back along the flow and takes the colour it finds there in the frame before
// (Stam, "Stable Fluids", SIGGRAPH 1999), which stays stable at any speed.
// The field is two layers of simplex noise (Perlin 2001) drifting past each
// other, so the eddies change as they turn.
//
// The picture is its own state: `previous` holds last frame's dye. A plain
// bilinear read blurs the dye a little every frame, and in seconds every
// edge is mud, so the read is a Catmull-Rom spline through the 4x4 texels
// round the point, folded into nine bilinear taps.

[Range(0, 3)] uniform float flow = 1;
[Range(1, 6)] uniform float eddies = 2.2;
[Range(0, 2)] uniform float ink = 1;
[Range(0, 1)] uniform float fade = 0.2;
uniform float2 pointer = float2(0.5, 0.5);
uniform float2 push = float2(0, 0);
uniform float stir = 0;

const float3 PAPER = float3(0.012, 0.013, 0.03);
const float SPEED = 0.07;

/** The stream function: two noise layers at different sizes drifting apart. */
float psi(float2 p, float t) {
    return simplex(p * eddies + float2(t * 0.11, t * 0.03)) + 0.3 * simplex(p * eddies * 2.3 + float2(-t * 0.05, t * 0.13));
}

/** Last frame's dye at `at` (in pixels, as fragCoord is), through a Catmull-Rom spline rather than a straight line between texels. */
float3 sharp(float2 at) {
    float2 c = floor(at - 0.5) + 0.5;
    float2 f = at - c;
    float2 w0 = f * (-0.5 + f * (1 - 0.5 * f));
    float2 w1 = 1 + f * f * (-2.5 + 1.5 * f);
    float2 w2 = f * (0.5 + f * (2 - 1.5 * f));
    float2 w3 = f * f * (-0.5 + 0.5 * f);
    float2 w12 = w1 + w2;
    float2 a = (c - 1) * texel;
    float2 m = (c + w2 / w12) * texel;
    float2 b = (c + 2) * texel;
    float3 sum = (tex2D(previous, float2(a.x, a.y)).rgb * w0.x + tex2D(previous, float2(m.x, a.y)).rgb * w12.x + tex2D(previous, float2(b.x, a.y)).rgb * w3.x) * w0.y;
    sum += (tex2D(previous, float2(a.x, m.y)).rgb * w0.x + tex2D(previous, float2(m.x, m.y)).rgb * w12.x + tex2D(previous, float2(b.x, m.y)).rgb * w3.x) * w12.y;
    sum += (tex2D(previous, float2(a.x, b.y)).rgb * w0.x + tex2D(previous, float2(m.x, b.y)).rgb * w12.x + tex2D(previous, float2(b.x, b.y)).rgb * w3.x) * w3.y;
    // The spline overshoots at a hard edge; dye is never below nothing.
    return max(sum, float3(0, 0, 0));
}

/** One of four inks. */
float3 inkColor(float i) {
    float3 a = lerp(#ff2f6d.rgb, #19c9ff.rgb, step(0.5, i));
    float3 b = lerp(#ffb320.rgb, #8a55ff.rgb, step(2.5, i));
    return lerp(a, b, step(1.5, i));
}

/** Where ink `i` is pouring in at time `t`, wandering a slow figure inside `extent`, the picture's half size. */
float2 source(float i, float t, float2 extent) {
    float a = 0.17 + 0.05 * i;
    float b = 0.23 + 0.04 * i;
    return float2(sin(t * a + i * 1.7) * 0.68 * extent.x, cos(t * b + i * 2.3) * 0.64 * extent.y);
}

float4 main() {
    float t = time;
    // One unit is the picture's shorter side, so a phone held upright sees
    // the same eddies across its width that a laptop sees down its height.
    float unit = min(resolution.x, resolution.y);
    float2 extent = resolution * 0.5 / unit;
    float2 q = (uv - 0.5) * resolution / unit;
    float dt = min(deltaTime, 0.05);

    // The curl, by central differences of the stream function.
    float e = 0.0015;
    float dx = psi(q + float2(e, 0), t) - psi(q - float2(e, 0), t);
    float dy = psi(q + float2(0, e), t) - psi(q - float2(0, e), t);
    float2 v = float2(dy, -dx) / (2 * e) * SPEED * flow;

    // A finger in the ink: a swirl round it and a shove the way it moves.
    float2 off = q - pointer;
    float near = exp(-dot(off, off) / 0.012) * stir;
    v += (float2(-off.y, off.x) * 6 + push * 1.2) * near;

    // Look back along the flow for the colour that arrives here, in pixels.
    // Ink that is not moving is copied as it is: the spline read lands a hair
    // off the texel, and the 16-bit picture loses that hair every frame until
    // ink that should stand still visibly fades.
    float2 back = v * dt * unit;
    float3 c = dot(back, back) < 1e-6 ? tex2D(previous, uv).rgb : sharp(uv * resolution - back);

    // The first frame: marbled lines of all four inks on the dark, so there is
    // a picture before any ink is poured, for the flow to start pulling apart.
    if (frame == 0) {
        float band = q.y * 4.5 + q.x * 0.9 + fbm(q * 2.2 + 3.1, 3) * 3.2;
        float k = floor(band) - 4 * floor(band / 4);
        float f = (frac(band) - 0.5) / 0.13;
        c = lerp(PAPER, inkColor(k), exp(-f * f));
    }

    // Old ink sinks back into the dark, thin ink faster than thick: an even
    // fade leaves every colour at half strength for a while, and half-strength
    // amber and teal are a brown that fills the picture.
    float rate = fade * lerp(2.5, 0.5, smoothstep(0.04, 0.4, luminance(c)));
    c = lerp(c, PAPER, 1 - exp(-rate * dt));

    // Four inks pour in, each where its source is now.
    for (int i = 0; i < 4; i++) {
        float fi = float(i);
        float2 d = q - source(fi, t, extent);
        float w = exp(-dot(d, d) / 0.008) * ink * dt * 8;
        c = lerp(c, inkColor(fi), min(w, 1));
    }
    // And the finger pours the four in turn, a few seconds each.
    float turn = floor(t * 0.3);
    c = lerp(c, inkColor(turn - 4 * floor(turn / 4)), min(near * ink * dt * 5, 1));

    return float4(c, 1);
}
