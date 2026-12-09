// The Mandelbulb, found by Daniel White and Paul Nylander in 2009: the
// Mandelbrot set's z -> z^2 + c carried into 3D by squaring a point's angles
// and length in spherical coordinates (raised to `power`, eight for the classic).
//
// It is drawn by sphere tracing (John C. Hart, "Sphere tracing", 1996): a
// distance estimate says how far each ray may step without passing through the
// surface. The estimate, 0.5 log(r) r / dr, and the orbit trap colouring follow
// Inigo Quilez, https://iquilezles.org/articles/mandelbulb/

uniform float3 eye = float3(0, 0.9, 2.6);
uniform float3 target = float3(0, 0, 0);
uniform float lens = 1.6;
// Shader 101: change this 8 to 5 and save. Then try 6 or 12.
[Range(2, 16)] uniform float power = 8;
[Range(2, 12, 1)] uniform int detail = 8;
[Range(0, 2)] uniform float glow = 0.9;
uniform float4 deep = #2a0f3d;
uniform float4 warm = #ffb35c;
uniform float4 cool = #3fc7d6;
uniform float4 sky = #0b0d1a;

const float BOUND = 1.25;
const int STEPS = 140;

// How far p is from the surface, at most. Cheap enough to call per step.
float bulb(float3 p) {
    float3 w = p;
    float dr = 1;
    float r = length(w);
    for (int i = 0; i < detail; i++) {
        if (r > 2) break;
        dr = power * pow(r, power - 1) * dr + 1;
        float b = power * acos(clamp(w.y / r, -1, 1));
        float a = power * atan2(w.x, w.z);
        w = p + pow(r, power) * float3(sin(b) * sin(a), cos(b), sin(b) * cos(a));
        r = length(w);
    }
    return 0.5 * log(r) * r / dr;
}

// The same orbit, remembering how close it came to the axes and the origin:
// the colour of the point the ray hit.
float4 trap(float3 p) {
    float3 w = p;
    float r = length(w);
    float4 t = float4(abs(w), r * r);
    for (int i = 0; i < detail; i++) {
        if (r > 2) break;
        float b = power * acos(clamp(w.y / r, -1, 1));
        float a = power * atan2(w.x, w.z);
        w = p + pow(r, power) * float3(sin(b) * sin(a), cos(b), sin(b) * cos(a));
        r = length(w);
        t = min(t, float4(abs(w), r * r));
    }
    return t;
}

float3 normalAt(float3 p, float e) {
    float2 k = float2(1, -1);
    return normalize(k.xyy * bulb(p + k.xyy * e) + k.yyx * bulb(p + k.yyx * e) + k.yxy * bulb(p + k.yxy * e) + k.xxx * bulb(p + k.xxx * e));
}

float3 backdrop(float3 rd) {
    float up = rd.y * 0.5 + 0.5;
    return lerp(sky.rgb * 0.6, sky.rgb * 2.2 + deep.rgb * 0.25, up);
}

float4 main() {
    float3 rd = lookRay(eye, target, lens);
    float3 ro = eye;

    // Only the ball the bulb lives in is worth marching through.
    float bo = dot(ro, rd);
    float disc = bo * bo - dot(ro, ro) + BOUND * BOUND;
    float3 back = backdrop(rd);
    if (disc < 0) return float4(back, 1);
    float t = max(0, -bo - sqrt(disc));
    float tFar = -bo + sqrt(disc);

    // A pixel's footprint grows with distance, so the surface only has to be
    // found to within the width of the pixel it is seen through.
    float cone = texel.y / lens;
    float closest = 10;
    int steps = 0;
    bool hit = false;
    for (int i = 0; i < STEPS; i++) {
        float d = bulb(ro + rd * t);
        closest = min(closest, d);
        if (d < cone * t * 0.5) { hit = true; break; }
        t += d;
        steps++;
        if (t > tFar) break;
    }

    // How near the ray came, in the bulb's units: zero at the ball's rim, so
    // the glow never outlines the ball it is marched in.
    float halo = glow * exp(-closest * 70);
    if (!hit) return float4(back + warm.rgb * halo * 0.3, 1);

    float3 p = ro + rd * t;
    float3 n = normalAt(p, max(cone * t * 0.5, 0.0004));
    float4 tr = trap(p);

    float3 albedo = lerp(deep.rgb, warm.rgb, saturate(1.6 * tr.y));
    albedo = lerp(albedo, cool.rgb, saturate(tr.x * tr.x * 2.2));
    albedo = lerp(albedo, #fff4e6.rgb, saturate(0.45 - tr.w) * 0.8);

    // Steps taken stand in for ambient occlusion: a ray that crept through
    // crevices to get here lands somewhere light reaches with difficulty.
    float occ = saturate(1 - float(steps) / 90);
    occ = occ * saturate(0.35 + 1.4 * sqrt(tr.w));

    float3 sun = normalize(float3(0.6, 0.8, 0.35));
    float diff = saturate(dot(n, sun));
    float fill = 0.5 + 0.5 * n.y;
    float rim = pow(saturate(1 + dot(n, rd)), 3);
    float spec = pow(saturate(dot(n, normalize(sun - rd))), 32) * diff;

    float3 col = albedo * (diff * #ffe2c2.rgb * 2.2 + fill * cool.rgb * 0.35 * occ + 0.08);
    col = col * (0.25 + 0.75 * occ);
    col = col + spec * 0.6 * occ + rim * warm.rgb * glow * 0.5 * occ;

    // Filmic tone curve (Narkowicz's fit of ACES), so bright rims roll off.
    col = saturate((col * (2.51 * col + 0.03)) / (col * (2.43 * col + 0.59) + 0.14));
    return float4(col, 1);
}
