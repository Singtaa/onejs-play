// A Cornell box, path traced. Each frame follows every pixel's ray through
// `spp` random light paths, bouncing off walls, a metal block and a glass ball,
// and folds them into the average of the frames before (`previous`), so the
// noise settles into soft shadows, colour bleeding from the red and green
// walls, and a caustic under the glass.
//
// The method: James Kajiya, "The rendering equation", SIGGRAPH 1986. The box:
// Goral, Torrance, Greenberg and Battaile, "Modeling the interaction of light
// between diffuse surfaces", SIGGRAPH 1984. Light is sampled directly at each
// diffuse bounce (next event estimation); metal fuzz and glass with Schlick's
// Fresnel follow Peter Shirley, "Ray Tracing in One Weekend".

uniform float3 eye = float3(0, 1, -3.7);
uniform float3 target = float3(0, 1, 0);
uniform float lens = 1.37;
// Paths a pixel already in the picture, and how many this frame adds.
uniform float samples = 0;
[Range(1, 8, 1)] uniform int spp = 1;
[Range(1, 10, 1)] uniform int bounces = 5;
[Range(0.2, 1.6)] uniform float lightSize = 0.6;
[Range(0, 1)] uniform float warmth = 0.5;
[Range(1, 2.4)] uniform float ior = 1.5;
[Range(0, 1)] uniform float roughness = 0.15;

const float PI = 3.14159265;
const float FAR = 1e4;
const float LIGHT_Y = 1.985;
// Half the room's width, and where its open side is: wider and deeper than
// the classic cube, so that at 16:9 the walls, floor and ceiling run out of
// the picture rather than leaving black around it.
const float ROOM_W = 1.45;
const float ROOM_FRONT = -2.2;

// What a ray can hit, by id.
const float FLOOR = 0;
const float CEILING = 1;
const float BACK = 2;
const float LEFT = 3;
const float RIGHT = 4;
const float LIGHT = 5;
const float GLASS = 6;
const float METAL = 7;
const float FRONT = 8;

const float3 BALL = float3(0.55, 0.42, -0.2);
const float BALL_R = 0.42;
const float3 BLOCK = float3(-0.5, 0.62, 0.3);
const float3 BLOCK_HALF = float3(0.3, 0.62, 0.3);
const float BLOCK_TURN = 0.38;

uint pcg(uint v) {
    uint state = v * 747796405u + 2891336453u;
    uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return (word >> 22u) ^ word;
}

float rnd(uint s) {
    return float(pcg(s)) / 4294967296.0;
}

float3 turnY(float3 v, float a) {
    float c = cos(a);
    float s = sin(a);
    return float3(c * v.x - s * v.z, v.y, s * v.x + c * v.z);
}

float safe(float d) {
    if (abs(d) < 1e-6) return 1e-6;
    return d;
}

// Which wall of the room is on an axis (0 x, 1 y, 2 z), on its high or low side.
float faceId(float axis, bool high) {
    if (axis == 0) return high ? RIGHT : LEFT;
    if (axis == 1) return high ? CEILING : FLOOR;
    return high ? BACK : FRONT;
}

float axisOf(float3 v, float t) {
    if (v.x == t) return 0;
    if (v.y == t) return 1;
    return 2;
}

// The room as one box, ROOM_W either side by 0..2 by ROOM_FRONT..1, open at the front
// from outside: from inside, the open side is a white wall behind the camera.
float2 room(float3 ro, float3 rd) {
    float3 inv = float3(1 / safe(rd.x), 1 / safe(rd.y), 1 / safe(rd.z));
    float3 a = (float3(-ROOM_W, 0, ROOM_FRONT) - ro) * inv;
    float3 b = (float3(ROOM_W, 2, 1) - ro) * inv;
    float3 lo = min(a, b);
    float3 hi = max(a, b);
    float tin = max(max(lo.x, lo.y), lo.z);
    float tout = min(min(hi.x, hi.y), hi.z);
    if (tout < max(tin, 1e-4)) return float2(FAR, -1);
    float inAxis = axisOf(lo, tin);
    float outAxis = axisOf(hi, tout);
    float3 high = sign(rd);
    if (tin > 1e-4 && !(inAxis == 2 && rd.z > 0)) {
        // An outside wall: the side the ray enters by.
        float hs = inAxis == 0 ? high.x : inAxis == 1 ? high.y : high.z;
        return float2(tin, faceId(inAxis, hs < 0));
    }
    float hs = outAxis == 0 ? high.x : outAxis == 1 ? high.y : high.z;
    return float2(tout, faceId(outAxis, hs > 0));
}

float sphere(float3 ro, float3 rd, float3 c, float r) {
    float3 oc = ro - c;
    float b = dot(oc, rd);
    float h = b * b - dot(oc, oc) + r * r;
    if (h < 0) return FAR;
    h = sqrt(h);
    float t = -b - h;
    if (t > 1e-4) return t;
    t = -b + h;
    if (t > 1e-4) return t;
    return FAR;
}

float block(float3 ro, float3 rd) {
    float3 o = turnY(ro - BLOCK, -BLOCK_TURN);
    float3 d = turnY(rd, -BLOCK_TURN);
    float3 inv = float3(1 / safe(d.x), 1 / safe(d.y), 1 / safe(d.z));
    float3 a = (-BLOCK_HALF - o) * inv;
    float3 b = (BLOCK_HALF - o) * inv;
    float3 lo = min(a, b);
    float3 hi = max(a, b);
    float tin = max(max(lo.x, lo.y), lo.z);
    float tout = min(min(hi.x, hi.y), hi.z);
    if (tout < max(tin, 1e-4)) return FAR;
    if (tin > 1e-4) return tin;
    return FAR;
}

// The nearest hit: distance and id.
float2 trace(float3 ro, float3 rd) {
    float2 h = room(ro, rd);
    float tl = (LIGHT_Y - ro.y) / safe(rd.y);
    if (tl > 1e-4 && rd.y > 0 && tl < h.x) {
        float3 q = ro + rd * tl;
        if (abs(q.x) < lightSize * 0.5 && abs(q.z) < lightSize * 0.5) h = float2(tl, LIGHT);
    }
    float ts = sphere(ro, rd, BALL, BALL_R);
    if (ts < h.x) h = float2(ts, GLASS);
    float tb = block(ro, rd);
    if (tb < h.x) h = float2(tb, METAL);
    return h;
}

float3 normalOf(float id, float3 p) {
    if (id == FLOOR) return float3(0, 1, 0);
    if (id == CEILING || id == LIGHT) return float3(0, -1, 0);
    if (id == BACK) return float3(0, 0, -1);
    if (id == FRONT) return float3(0, 0, 1);
    if (id == LEFT) return float3(1, 0, 0);
    if (id == RIGHT) return float3(-1, 0, 0);
    if (id == GLASS) return normalize(p - BALL);
    float3 q = turnY(p - BLOCK, -BLOCK_TURN) / BLOCK_HALF;
    float3 a = abs(q);
    float3 n = float3(0, 0, sign(q.z));
    if (a.x > a.y && a.x > a.z) n = float3(sign(q.x), 0, 0);
    if (a.y > a.x && a.y > a.z) n = float3(0, sign(q.y), 0);
    return turnY(n, BLOCK_TURN);
}

float3 albedoOf(float id) {
    if (id == LEFT) return #c4302b;
    if (id == RIGHT) return #3f9e45;
    return #e6e0d4;
}

float3 lightColor() {
    return lerp(#cfe0ff.rgb, #ffc58a.rgb, warmth) * (13.0 / max(lightSize * lightSize, 0.04)) * 0.36;
}

// A direction about n, more of them near n, as a diffuse surface scatters.
float3 cosineAbout(float3 n, float a, float b) {
    float3 side = normalize(cross(abs(n.y) < 0.99 ? float3(0, 1, 0) : float3(1, 0, 0), n));
    float3 other = cross(n, side);
    float r = sqrt(a);
    float phi = 2 * PI * b;
    return normalize(side * (r * cos(phi)) + other * (r * sin(phi)) + n * sqrt(max(0, 1 - a)));
}

float3 inBall(float a, float b, float c) {
    float z = 2 * a - 1;
    float r = sqrt(max(0, 1 - z * z));
    float phi = 2 * PI * b;
    return float3(r * cos(phi), r * sin(phi), z) * pow(c, 0.3333);
}

float4 main() {
    float3 fwd = normalize(target - eye);
    float3 right = normalize(cross(float3(0, 1, 0), fwd));
    float3 up = cross(fwd, right);
    float3 center = lookRay(eye, target, lens);
    float3 plane = center * (lens / dot(center, fwd));
    float3 Le = lightColor();
    float area = lightSize * lightSize;

    // A fresh seed a pixel a frame: `frame` counts every draw, whatever the cart
    // has told the program yet.
    uint seed = pcg(uint(fragCoord.x) + uint(fragCoord.y) * 8192u) ^ pcg(uint(frame) * 9781u + uint(samples) * 131u + 17u);
    uint n = 0u;
    float3 total = 0;

    for (int s = 0; s < spp; s++) {
        float2 jitter = float2(rnd(seed + n), rnd(seed + n + 1u)) - 0.5;
        n += 2u;
        float3 rd = normalize(plane + (right * jitter.x + up * jitter.y) * texel.y);
        float3 ro = eye;
        float3 carried = 1;
        float3 seen = 0;
        bool sharp = true;

        // One trace a step, so the renderer stays small enough to compile
        // quickly everywhere: a diffuse bounce spends the next step on its
        // shadow ray toward the lamp, then carries on where it left off.
        int b = 0;
        bool probing = false;
        float3 probeGain = 0;
        float3 resumeDir = 0;
        for (int step = 0; step < bounces * 2; step++) {
            float2 h = trace(ro, rd);
            if (probing) {
                if (h.y == LIGHT) seen += probeGain;
                probing = false;
                rd = resumeDir;
            } else {
                if (h.x >= FAR || b >= bounces) break;
                float3 p = ro + rd * h.x;
                float id = h.y;
                if (id == LIGHT) {
                    if (sharp) seen += carried * Le;
                    break;
                }
                float3 nrm = normalOf(id, p);

                if (id == GLASS) {
                    bool outside = dot(rd, nrm) < 0;
                    float3 nn = nrm;
                    float eta = 1 / ior;
                    if (!outside) { nn = -nrm; eta = ior; }
                    float cosi = min(1, -dot(rd, nn));
                    float sint2 = eta * eta * (1 - cosi * cosi);
                    float r0 = (1 - ior) / (1 + ior);
                    r0 = r0 * r0;
                    float fres = r0 + (1 - r0) * pow(1 - cosi, 5);
                    if (sint2 > 1 || rnd(seed + n) < fres) {
                        rd = reflect(rd, nn);
                        ro = p + nn * 1e-3;
                    } else {
                        // Snell's law: bend toward the normal by eta.
                        rd = normalize(rd * eta + nn * (eta * cosi - sqrt(1 - sint2)));
                        ro = p - nn * 1e-3;
                    }
                    n += 1u;
                    sharp = true;
                } else {
                    // Walls are seen from either side; face the ray.
                    if (dot(nrm, rd) > 0) nrm = -nrm;
                    ro = p + nrm * 1e-3;
                    if (id == METAL) {
                        float3 fuzz = inBall(rnd(seed + n), rnd(seed + n + 1u), rnd(seed + n + 2u));
                        n += 3u;
                        rd = normalize(reflect(rd, nrm) + fuzz * roughness);
                        if (dot(rd, nrm) <= 0) break;
                        carried *= #e8b86a;
                        sharp = true;
                    } else {
                        float3 albedo = albedoOf(id);
                        // Toward a random point on the lamp: the next step
                        // checks nothing is in the way.
                        float3 onLamp = float3((rnd(seed + n) - 0.5) * lightSize, LIGHT_Y, (rnd(seed + n + 1u) - 0.5) * lightSize);
                        n += 2u;
                        float3 toLamp = onLamp - ro;
                        float d2 = dot(toLamp, toLamp);
                        float3 L = toLamp / sqrt(d2);
                        float cosS = dot(nrm, L);
                        resumeDir = cosineAbout(nrm, rnd(seed + n), rnd(seed + n + 1u));
                        n += 2u;
                        rd = resumeDir;
                        if (cosS > 0 && L.y > 0) {
                            probeGain = carried * albedo / PI * Le * cosS * L.y * area / d2;
                            probing = true;
                            rd = L;
                        }
                        carried *= albedo;
                        sharp = false;
                    }
                }

                // Past the third bounce, end dim paths at random and brighten the rest to match.
                b++;
                if (b > 3) {
                    float keep = min(0.95, max(carried.x, max(carried.y, carried.z)));
                    if (rnd(seed + n) > keep) break;
                    n += 1u;
                    carried /= keep;
                }
            }
        }
        // A rare path that finds the lamp through the glass is a bright speck
        // for many frames; capping it costs a little of the caustic's glow.
        total += min(seen, float3(3, 3, 3));
    }

    float3 sample = total / float(spp);
    // Every path weighs the same, however many arrived in this frame.
    float weight = float(spp) / (samples + float(spp));
    if (frame == 0) weight = 1;
    float3 before = tex2D(previous, uv).rgb;
    return float4(lerp(before, sample, weight), 1);
}
