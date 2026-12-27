// Freestanding extraction of AbsentMotion shared/cpp/easing.cpp + motion.cpp math
// (Apache-2.0, Comett1225/AbsentMotion), compiled for wasm32 with clang -nostdlib.
typedef float f32;
typedef double f64;
typedef unsigned long long u64;
typedef long long i64;

extern "C" double cos(double);
extern "C" double pow(double, double);
extern "C" double sin(double);
extern "C" double fmod(double, double);

namespace {
constexpr double kPi = 3.14159265358979323846;
constexpr double kTau = 6.283185307179586;
constexpr double kMinBounce = 0.0055;
constexpr double kBounceSlack = 1e-6;
constexpr double kFltMax = 3.402823466e+38F;

inline double fmin(double a, double b) { return a < b ? a : b; }
inline double fmax(double a, double b) { return a > b ? a : b; }
inline double fabs(double a) { return __builtin_fabs(a); }
inline double floor(double a) { return __builtin_floor(a); }
inline bool finite(double a) { return __builtin_isfinite(a); }

struct Easing {
    int type = 0, count = 0, reversals = 0;
    float p[8] = {};
};

double BezierAt(double a, double b, double s) {
    const double c1 = 3 * a, c2 = 3 * (b - a) - c1, c3 = 1 - c1 - c2;
    return ((c3 * s + c2) * s + c1) * s;
}
double BezierSlope(double a, double b, double s) {
    const double c1 = 3 * a, c2 = 3 * (b - a) - c1, c3 = 1 - c1 - c2;
    return (3 * c3 * s + 2 * c2) * s + c1;
}
double CubicBezier(double x1, double y1, double x2, double y2, double u) {
    x1 = fmin(fmax(x1, 0.0), 1.0);
    x2 = fmin(fmax(x2, 0.0), 1.0);
    if (u <= 0) return u * (x1 > 0 ? y1 / x1 : y1 == 0 && x2 > 0 ? y2 / x2 : 0);
    if (u >= 1) return 1 + (u - 1) * (x2 < 1 ? (y2 - 1) / (x2 - 1) : y2 == 1 && x1 < 1 ? (y1 - 1) / (x1 - 1) : 0);
    double s = u;
    bool found = false;
    for (int i = 0; i < 8; i++) {
        const double miss = BezierAt(x1, x2, s) - u;
        if (fabs(miss) < 1e-5) { found = s >= 0 && s <= 1; break; }
        const double slope = BezierSlope(x1, x2, s);
        if (fabs(slope) < 1e-6) break;
        s -= miss / slope;
    }
    if (!found) {
        double lo = 0, hi = 1;
        for (int i = 0; i < 60; i++) {
            s = (lo + hi) / 2;
            if (BezierAt(x1, x2, s) < u) lo = s;
            else hi = s;
        }
    }
    return BezierAt(y1, y2, s);
}
double Bounce(double L, double b, double u) {
    if (!(L > 0)) return u;
    const double drop = L / 2;
    if (u < drop) return (u / drop) * (u / drop);
    double start = drop, length = L * b, height = b;
    for (int i = 0; i < 10000 && height >= kMinBounce && (start + length <= 1 + kBounceSlack || (u < 1 && length >= 0.1 && 3 * (1 - start) >= length)); i++) {
        if (u < start + length) return 1 - 4 * height * (u - start) * (start + length - u) / (length * length);
        start += length;
        length *= b;
        height *= b;
    }
    return 1;
}
double Elastic(double a, double c, double d, double u) {
    if (!(a > 0)) return u;
    const double power = 1 + 15 * c * c;
    auto ring = [&](double t) { return 1 - d * pow(fabs(1 - t), power) * cos(kPi * t / a); };
    const double x = u / a;
    if (x >= 1) return ring(u);
    const double fade = x * x * x;
    return fade * ring(u) + (1 - fade) * ring(a) * (1 - cos(kPi * x)) / 2;
}
double Cyclic(double a, double b, double c, double d, double pause, double alt, double u) {
    if (!(a > 0)) return u;
    const double scaled = u / a;
    const long long cycle = (long long)floor(scaled);
    const double phase = scaled - (double)cycle;
    const double hold = fmin(fmax(pause, 0.0), 0.9);
    const double active = 1.0 - hold;
    double wave;
    if (alt >= 0.5) {
        if (phase >= active) wave = 0.5;
        else {
            const double lp = active > 1e-6 ? phase / active : 0.0;
            const double eased = (1.0 - b) * (1.0 - cos(kPi * lp)) / 2.0 + b * lp;
            wave = (cycle & 1LL) == 0 ? 0.5 * (1.0 - eased) : 0.5 * (1.0 + eased);
        }
    } else {
        if (phase >= active) wave = 0.0;
        else {
            const double lp = active > 1e-6 ? phase / active : 0.0;
            const double s = c >= 1.0 - 1e-6 ? lp : (lp < c ? lp / c : (1.0 - lp) / (1.0 - c));
            wave = (1.0 - b) * (1.0 - cos(kPi * s)) / 2.0 + b * s;
        }
    }
    return d * u + (1.0 - d * u) * wave;
}
const unsigned char kTable[256] = {
    151,160,137,91,90,15,131,13,201,95,96,53,194,233,7,225,140,36,103,30,69,142,8,99,37,240,21,10,23,190,6,148,
    247,120,234,75,0,26,197,62,94,252,219,203,117,35,11,32,57,177,33,88,237,149,56,87,174,20,125,136,171,168,68,175,
    74,165,71,134,139,48,27,166,77,146,158,231,83,111,229,122,60,211,133,230,220,105,92,41,55,46,245,40,244,102,143,54,
    65,25,63,161,1,216,80,73,209,76,132,187,208,89,18,169,200,196,135,130,116,188,159,86,164,100,109,198,173,186,3,64,
    52,217,226,250,124,123,5,202,38,147,118,126,255,82,85,212,207,206,59,227,47,16,58,17,182,189,28,42,223,183,170,213,
    119,248,152,2,44,154,163,70,221,153,101,155,167,43,172,9,129,22,39,253,19,98,108,110,79,113,224,232,178,185,112,104,
    218,246,97,228,251,34,242,193,238,210,144,12,191,179,162,241,81,51,145,235,249,14,239,107,49,192,214,31,181,199,106,157,
    184,84,204,176,115,121,50,45,127,4,150,254,138,236,205,93,222,114,67,29,24,72,243,141,128,195,78,66,215,61,156,180,
};
double SimplexNoise2(double x, double y, bool standard) {
    if (!(fabs(x) < 1e9 && fabs(y) < 1e9)) return 0;
    static const signed char kGrad[12][2] = {{1,1},{-1,1},{1,-1},{-1,-1},{1,0},{-1,0},{1,0},{-1,0},{0,1},{0,-1},{0,1},{0,-1}};
    auto perm = [](int i, bool standard) { return kTable[standard ? i & 255 : i % 255]; };
    const double F2 = 0.36602540378443864676, G2 = 0.21132486540518711775;
    const double skew = (x + y) * F2;
    const double i = floor(x + skew), j = floor(y + skew);
    const double unskew = (i + j) * G2;
    const double x0 = x - (i - unskew), y0 = y - (j - unskew);
    const int i1 = x0 > y0, j1 = !i1;
    const double dx[3] = {x0, x0 - i1 + G2, x0 - 1 + 2 * G2};
    const double dy[3] = {y0, y0 - j1 + G2, y0 - 1 + 2 * G2};
    const int ii = (int)i & 255, jj = (int)j & 255;
    const int grad[3] = {perm(ii + perm(jj, standard), standard) % 12, perm(ii + i1 + perm(jj + j1, standard), standard) % 12,
                         perm(ii + 1 + perm(jj + 1, standard), standard) % 12};
    double sum = 0;
    for (int c = 0; c < 3; c++) {
        double w = 0.5 - dx[c] * dx[c] - dy[c] * dy[c];
        if (w > 0) {
            w *= w;
            sum += w * w * (kGrad[grad[c]][0] * dx[c] + kGrad[grad[c]][1] * dy[c]);
        }
    }
    return 70 * sum;
}
double Simplex3(double x, double y, double z) {
    static const signed char kGrad[12][3] = {{1, 1, 0}, {-1, 1, 0}, {1, -1, 0}, {-1, -1, 0}, {1, 0, 1}, {-1, 0, 1},
                                             {1, 0, -1}, {-1, 0, -1}, {0, 1, 1}, {0, -1, 1}, {0, 1, -1}, {0, -1, -1}};
    if (!(fabs(x) < 1e9 && fabs(y) < 1e9 && fabs(z) < 1e9)) return 0;
    auto perm = [](int i) { return (int)kTable[i % 255]; };
    const double skew = (x + y + z) / 3;
    const double i = floor(x + skew), j = floor(y + skew), k = floor(z + skew);
    const double unskew = (i + j + k) / 6;
    const double x0 = x - (i - unskew), y0 = y - (j - unskew), z0 = z - (k - unskew);
    int o1[3], o2[3];
    if (x0 >= y0) {
        if (y0 >= z0) { o1[0] = 1; o1[1] = 0; o1[2] = 0; o2[0] = 1; o2[1] = 1; o2[2] = 0; }
        else if (x0 >= z0) { o1[0] = 1; o1[1] = 0; o1[2] = 0; o2[0] = 1; o2[1] = 0; o2[2] = 1; }
        else { o1[0] = 0; o1[1] = 0; o1[2] = 1; o2[0] = 1; o2[1] = 0; o2[2] = 1; }
    } else {
        if (y0 < z0) { o1[0] = 0; o1[1] = 0; o1[2] = 1; o2[0] = 0; o2[1] = 1; o2[2] = 1; }
        else if (x0 < z0) { o1[0] = 0; o1[1] = 1; o1[2] = 0; o2[0] = 0; o2[1] = 1; o2[2] = 1; }
        else { o1[0] = 0; o1[1] = 1; o1[2] = 0; o2[0] = 1; o2[1] = 1; o2[2] = 0; }
    }
    const int corner[4][3] = {{0, 0, 0}, {o1[0], o1[1], o1[2]}, {o2[0], o2[1], o2[2]}, {1, 1, 1}};
    const int ii = (int)i & 255, jj = (int)j & 255, kk = (int)k & 255;
    double sum = 0;
    for (int c = 0; c < 4; c++) {
        const int* o = corner[c];
        const double dx = x0 - o[0] + c / 6.0, dy = y0 - o[1] + c / 6.0, dz = z0 - o[2] + c / 6.0;
        double w = 0.6 - dx * dx - dy * dy - dz * dz;
        if (w <= 0) continue;
        const signed char* g = kGrad[perm(ii + o[0] + perm(jj + o[1] + perm(kk + o[2]))) % 12];
        w *= w;
        sum += w * w * (g[0] * dx + g[1] * dy + g[2] * dz);
    }
    return 32 * sum;
}
double Random(const Easing& e, double u) {
    u = fmin(fmax(u, 0.0), 1.0);
    const double frequency = e.p[0], magnitude = e.p[1], seed = e.p[2];
    const double attenuation = e.count > 3 ? e.p[3] : 0.5;
    const double warp = e.count > 4 ? e.p[4] : 0.5;
    const double tilt = e.count > 5 ? e.p[5] : 0.0;
    const double k = 1 + 10 * fabs(warp - 0.5);
    const double line = warp < 0.5 ? pow(u, k) : 1 - pow(1 - u, k);
    const double trend = line + tilt * (1 - 2 * line);
    const double ends = 1 - pow(fabs(1 - 2 * u), 3);
    const double envelope = fmin(1.0, 2 - 2 * attenuation) * u + fmin(1.0, 2 * attenuation) * (1 - u);
    const double noise = SimplexNoise2(frequency * 30 * u, seed * 10, false) +
                         0.5 * SimplexNoise2(frequency * 60 * u, seed * 10 + 23453.234534, false);
    return trend + magnitude * ends * envelope * envelope * noise;
}
double Step(double L, double smoothing, double u) {
    if (!(L > 0)) return u;
    const double stair = floor(u / L);
    const double rise = smoothing * L;
    const double into = u - stair * L - (L - rise);
    double up = 0;
    if (rise > 0 && into > 0) {
        const double x = into / rise;
        up = x * x * (3 - 2 * x);
    }
    return L * (stair + up);
}
double ElasticStep(double L, double magnitude, double u) {
    if (!(L > 0)) return u;
    const double stair = floor(u / L);
    if (stair < 1) return 0;
    const double spring = 1 - magnitude / 2;
    return L * (stair - 1 + Elastic(0.5 - 0.45 * magnitude, spring, spring, u / L - stair));
}
double Curve(const Easing& e, double u) {
    const float* p = e.p;
    switch (e.type) {
        case 1: return CubicBezier(p[0], p[1], p[2], p[3], u);
        case 2: return Bounce(p[0], p[1], u);
        case 3: return Elastic(p[0], p[2], p[3], u);
        case 4: return Cyclic(p[0], p[1], p[2], p[3], e.count > 5 ? p[5] : 0.0, e.count > 6 ? p[6] : 0.0, u);
        case 5: return Random(e, u);
        case 6: return Step(p[0], p[1], u);
        case 7: return ElasticStep(p[0], p[1], u);
        default: return u;
    }
}

u64 Mix(u64 x) {
    x += 0x9e3779b97f4a7c15ull;
    x = (x ^ (x >> 30)) * 0xbf58476d1ce4e5b9ull;
    x = (x ^ (x >> 27)) * 0x94d049bb133111ebull;
    return x ^ (x >> 31);
}
double Unit(u64 seed, i64 k) { return (Mix(seed ^ Mix((u64)k)) >> 11) * (1.0 / 9007199254740992.0); }
double Noise(double x, double y, bool standard = false) { return fmin(fmax(SimplexNoise2(x, y, standard), -1.0), 1.0); }
double Plane(float seed, int channel) { return seed * 7.919 + channel * 101.37 + 0.5; }
double Wave(double cycles, float kind) {
    const double f = cycles - floor(cycles);
    if (kind >= 0.5f) return 1 - 4 * fabs(fmod(f + 0.25, 1.0) - 0.5);
    return sin(kTau * f);
}
}

extern "C" float am_ease(int type, int count, int reversals, float time, float p0, float p1, float p2, float p3, float p4, float p5, float p6, float p7) {
    Easing e;
    e.type = type;
    e.count = count;
    e.reversals = reversals;
    e.p[0] = p0; e.p[1] = p1; e.p[2] = p2; e.p[3] = p3;
    e.p[4] = p4; e.p[5] = p5; e.p[6] = p6; e.p[7] = p7;
    double u = finite(time) ? time : time > 0 ? 1 : 0;
    const bool reversed = e.reversals & 1;
    if (reversed) u = 1 - u;
    double v = Curve(e, u);
    if (!finite(v)) v = u;
    if (reversed) v = 1 - v;
    return (float)fmin(fmax(v, -kFltMax), kFltMax);
}

extern "C" double am_simplex2(double x, double y, int standard) { return SimplexNoise2(x, y, standard != 0); }
extern "C" double am_noise(double x, double y, int standard) { return Noise(x, y, standard != 0); }
extern "C" double am_wave(double cycles, int kind) { return Wave(cycles, (float)kind); }
extern "C" double am_unit(double seed, double k) { return Unit((u64)(i64)seed, (i64)k); }
extern "C" double am_mix(double x) { return (double)Mix((u64)(i64)x); }
extern "C" void am_displace(int style, float scatter, float magnitude, float seed, float evolution, float drift, float atX, float atY, double* out) {
    if (style < 1) {
        const double sc = scatter / 100;
        const double x = evolution + drift + sc * atX;
        const double y = Plane(seed, 0) + sc * atY;
        out[0] = magnitude * Noise(x, y);
        out[1] = magnitude * Noise(x + 57.31, y + 23.17);
        return;
    }
    const double x = scatter * atX / 50, y = scatter * atY / 500, z = evolution + drift;
    out[0] = magnitude * Simplex3(x + seed * 54623.245, y, z + seed * 49235.3198);
    out[1] = magnitude * Simplex3(x, y + seed * 8723.5647, z + seed * 19337.9404 - 211.671);
}
