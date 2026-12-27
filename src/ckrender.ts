import { evalAnim, type Anim, type Layer, type Scene, type Effect, type GradientSpec, type EdgeSpec, type FreehandStrokeSpec, utf8ByteToUtf16 } from './amxml';
import { applyMotion, type MotionDelta } from './motion';
import { wave, unit } from './easing';
import { typefaceFor, getParagraphProvider, fontAliasForText, type CkEnv } from './ck';
import { TextPhysicsSim, type GlyphBodySpec, type ColliderShape, type TextPhysicsParams, type Affine } from './textphysics';
import { getEffectDef, resolveEffectParams, effShort, targetNameFor, NATIVE_EFFECT_NAMES, effectImageCache, effectParamScalar, effectParamColor, usesGenericSkSL, type EffectDef } from './effectdefs';
import type { MediaLookup, MediaResource } from './render';
import type { ModelMesh } from './models';

type Mat = [number, number, number, number, number, number];
const ZERO_POS = [0, 0];
type P2Local = [number, number][];
function argbHexColor(s: string, fallback: RGBA): RGBA {
  if (!s || !s.startsWith('#')) return fallback;
  const n = parseInt(s.slice(1), 16);
  if (!Number.isFinite(n)) return fallback;
  if (s.length === 7) return [((n >>> 16) & 255) / 255, ((n >>> 8) & 255) / 255, (n & 255) / 255, 1];
  return [((n >>> 16) & 255) / 255, ((n >>> 8) & 255) / 255, (n & 255) / 255, ((n >>> 24) & 255) / 255];
}
function txtSizeFallback(l: Layer): number { return l.text ? l.text.size : 24; }
const IDENT: Mat = [1, 0, 0, 1, 0, 0];

function mul(m: Mat, n: Mat): Mat {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}
function dom(m: Mat): DOMMatrix { return new DOMMatrix([m[0], m[1], m[2], m[3], m[4], m[5]]); }
function deg(d: number): number { return (d * Math.PI) / 180; }
function lm4OrSelf(l: Layer, self: any): DOMMatrix { return (self as any).localMat4(l, (self as any).localU(l, (self as any).timeMs), (self as any).timeMs); }

export function effName(id: string): string {
  return id.replace(/^(?:com\.alightcreative\.(?:effects\.)?|absent\.)/, '').toLowerCase();
}

const BLEND_NAMES: Record<string, string> = {
  normal: 'SrcOver', src: 'SrcOver', srcover: 'SrcOver', srcatop: 'SrcATop', srcin: 'SrcIn', srcout: 'SrcOut',
  dst: 'DstOver', dstover: 'DstOver', dstin: 'DstIn', dstout: 'DstOut', dsttatop: 'DstATop', dsttatop2: 'DstATop',
  plus: 'Plus', add: 'Plus', lineardodge: 'Plus', screen: 'Screen', multiply: 'Multiply', overlay: 'Overlay',
  darken: 'Darken', lighten: 'Lighten', colorburn: 'ColorBurn', linearburn: 'Multiply', colordodge: 'ColorDodge',
  difference: 'Difference', exclusion: 'Exclusion', hardlight: 'HardLight', softlight: 'SoftLight', hue: 'Hue',
  saturation: 'Saturation', color: 'Color', luminosity: 'Luminosity', xor: 'Xor',
};

function parseHexColor(s: string): [number, number, number, number] {
  if (!s.startsWith('#')) return [0, 0, 0, 0];
  const n = parseInt(s.slice(1), 16);
  // Alight Motion colours are #AARRGGBB.
  return [((n >>> 16) & 255) / 255, ((n >>> 8) & 255) / 255, (n & 255) / 255, ((n >>> 24) & 255) / 255];
}

type RGBA = [number, number, number, number];

function animRGBA(a: Anim | undefined, t: number, fallback: RGBA): RGBA {
  if (!a || (!a.value.length && !a.keys.length)) return fallback;
  return [0, 1, 2, 3].map((i) => evalAnim(a, i, t, fallback[i])) as RGBA;
}
function animColor(a: Anim | undefined, t: number, fallback: RGBA): RGBA {
  if (!a || (!a.value.length && !a.keys.length)) return fallback;
  const c = [0, 1, 2, 3].map((i) => evalAnim(a, i, t, i === 0 ? 1 : 255));
  if (c.some((v) => v > 1.001)) return [c[1] / 255, c[2] / 255, c[3] / 255, Math.max(0, Math.min(1, c[0] / 255))];
  return [c[1], c[2], c[3], Math.max(0, Math.min(1, c[0]))];
}

const CLOUD_SKSL_MAX_SIDE = 384;
const CM_ID: number[] = [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0];
function cursorSliceText(content: string, startF: number, endF: number): string {
  const units = Array.from(content);
  const n = units.length;
  const from = Math.max(0, Math.min(n, Math.round(startF * n)));
  const to = Math.max(from, Math.min(n, Math.round(endF * n)));
  return units.filter((u, i) => (i >= from && i < to) || (i < from && u === '\n')).join('');
}
function cmMul(a: number[], b: number[]): number[] {
  const r = new Array(20).fill(0);
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      let v = 0;
      for (let k = 0; k < 4; k++) v += a[i * 5 + k] * b[k * 5 + j];
      r[i * 5 + j] = v;
    }
    let t = a[i * 5 + 4];
    for (let k = 0; k < 4; k++) t += a[i * 5 + k] * b[k * 5 + 4];
    r[i * 5 + 4] = t;
  }
  return r;
}
function cmBrightness(v: number): number[] { return [v, 0, 0, 0, 0, 0, v, 0, 0, 0, 0, 0, v, 0, 0, 0, 0, 0, 1, 0]; }
function cmContrast(c: number): number[] { const o = 0.5 * (1 - c); return [c, 0, 0, 0, o, 0, c, 0, 0, o, 0, 0, c, 0, o, 0, 0, 0, 1, 0]; }
function cmSaturate(s: number): number[] {
  const lr = 0.2126, lg = 0.7152, lb = 0.0722;
  return [
    lr + (1 - lr) * s, lg - lg * s, lb - lb * s, 0, 0,
    lr - lr * s, lg + (1 - lg) * s, lb - lb * s, 0, 0,
    lr - lr * s, lg - lg * s, lb + (1 - lb) * s, 0, 0,
    0, 0, 0, 1, 0,
  ];
}
function cmHue(degVal: number): number[] {
  const a = deg(degVal), c = Math.cos(a), s = Math.sin(a);
  const lr = 0.213, lg = 0.715, lb = 0.072;
  return [
    lr + c * (1 - lr) + s * -lr, lg + c * -lg + s * -lg, lb + c * -lb + s * (1 - lb), 0, 0,
    lr + c * -lr + s * 0.143, lg + c * (1 - lg) + s * 0.14, lb + c * -lb + s * -0.283, 0, 0,
    lr + c * -lr + s * -(1 - lr), lg + c * -lg + s * lg, lb + c * (1 - lb) + s * lb, 0, 0,
    0, 0, 0, 1, 0,
  ];
}
function cmBlend(target: number[], amount: number): number[] {
  const k = Math.max(0, Math.min(1, amount));
  return CM_ID.map((v, i) => v * (1 - k) + target[i] * k);
}
function cmSepia(amount: number): number[] {
  const sep = [0.393, 0.769, 0.189, 0, 0, 0.349, 0.686, 0.168, 0, 0, 0.272, 0.534, 0.131, 0, 0, 0, 0, 0, 1, 0];
  return cmBlend(sep, amount);
}
function cmInvert(amount: number): number[] {
  const a = Math.max(0, Math.min(1, amount)), s = 1 - 2 * a, o = a;
  return [s, 0, 0, 0, o, 0, s, 0, 0, o, 0, 0, s, 0, o, 0, 0, 0, 1, 0];
}
function cmTint(rgb: [number, number, number], amount: number): number[] {
  const a = Math.max(0, Math.min(1, amount)), s = 1 - a;
  return [s, 0, 0, 0, rgb[0] * a, 0, s, 0, 0, rgb[1] * a, 0, 0, s, 0, rgb[2] * a, 0, 0, 0, 1, 0];
}

export class CkRenderer {
  private ck: any;
  private env: CkEnv;
  private surface: any = null;
  private canvasCk: any = null;
  private bw = 1;
  private bh = 1;
  private surfaceW = 0;
  private surfaceH = 0;
  private base: Mat = IDENT;
  private timeMs = 0;
  private motionCache = new Map<string, MotionDelta>();
  private imageCache = new WeakMap<object, any>();
  private keyedCache = new WeakMap<object, Map<string, any>>();
  private widthCache = new Map<string, Map<string, number>>();
  private pixelCanvas: HTMLCanvasElement | null = null;
  private videoCanvas: HTMLCanvasElement | null = null;
  private videoImage: any = null;
  private runtimeCache = new Map<string, any | null>();
  private defImageCache = new Map<string, any | null>();
  private currentSurface: any = null;
  private synthCache = new Map<string, any>();
  private modelAtlases = new WeakMap<ModelMesh, { image: any; shader: any; cols: number; cell: number; slots: Map<number, number> }>();
  private fillOverride: any = null;
  private fillOverrideAlpha = 1;
  private silhouetteMode = false;
  private pendingBackdrop: { img: any; localToImage: DOMMatrix } | null = null;
  private scene3d = false;
  private activeCamera: Layer | null = null;
  private projResolver: ((layer: Layer, ms: number) => DOMMatrix | null) | null = null;
  private suppressProj4 = false;
  private postFlushCleanup: (() => void)[] = [];
  private surfacePool: { surface: any; w: number; h: number; busy: boolean }[] = [];
  private textContext: { layers: Layer[]; index: number; worldAt: (layer: Layer, ms: number) => Mat; timeMs: number } | null = null;
  private physicsSims = new Map<string, { sim: TextPhysicsSim; boxes: GlyphBodySpec[] }>();
  private scratchGlyph = new Uint16Array(1);

  constructor(private canvasEl: HTMLCanvasElement, private scene: Scene, private media: MediaLookup, env: CkEnv) {
    this.env = env;
    this.ck = env.ck;
    this.scene3d = this.detectSpatial3D(scene);
  }

  dispose() {
    if (this.surface) { try { this.surface.delete(); } catch { } this.surface = null; this.canvasCk = null; this.currentSurface = null; }
    this.surfaceW = 0; this.surfaceH = 0;
    for (const e of this.surfacePool) { try { e.surface.delete(); } catch { } }
    this.surfacePool = [];
    for (const img of this.synthCache.values()) { try { img.delete(); } catch { } }
    this.synthCache.clear();
    for (const img of this.defImageCache.values()) { if (img) { try { img.delete(); } catch { } } }
    this.defImageCache.clear();
    for (const rt of this.runtimeCache.values()) { if (rt) { try { rt.delete(); } catch { } } }
    this.runtimeCache.clear();
  }

  private acquireSurface(w: number, h: number): any | null {
    w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
    for (const e of this.surfacePool) {
      if (!e.busy && e.w === w && e.h === h) {
        e.busy = true;
        const c = e.surface.getCanvas();
        try { while (c.getSaveCount() > 1) c.restore(); } catch { }
        c.clear(this.ck.Color4f(0, 0, 0, 0));
        return e.surface;
      }
    }
    const surface = this.ck.MakeSurface(w, h);
    if (!surface) return null;
    const c = surface.getCanvas();
    c.clear(this.ck.Color4f(0, 0, 0, 0));
    this.surfacePool.push({ surface, w, h, busy: true });
    return surface;
  }

  private releaseSurface(surface: any) {
    if (!surface) return;
    for (const e of this.surfacePool) if (e.surface === surface) { e.busy = false; return; }
  }

  private ensureSurface() {
    if (this.surface && this.surfaceW === this.canvasEl.width && this.surfaceH === this.canvasEl.height) return;
    this.dispose();
    this.bw = this.canvasEl.width;
    this.bh = this.canvasEl.height;
    this.surface = this.ck.MakeSWCanvasSurface(this.canvasEl);
    if (!this.surface) throw new Error('CanvasKit surface unavailable');
    this.surfaceW = this.bw;
    this.surfaceH = this.bh;
    this.canvasCk = this.surface.getCanvas();
    this.currentSurface = this.surface;
  }

  readyForDraw(): boolean { return !!this.surface && this.surfaceW === this.canvasEl.width && this.surfaceH === this.canvasEl.height; }

  resize(cssWidth: number, cssHeight: number, dpr = Math.min(2, window.devicePixelRatio || 1)) {
    const bw = Math.max(1, Math.round(cssWidth * dpr));
    const bh = Math.max(1, Math.round(cssHeight * dpr));
    this.canvasEl.width = bw;
    this.canvasEl.height = bh;
    this.ensureSurface();
    this.base = [this.bw / this.scene.width, 0, 0, this.bh / this.scene.height, 0, 0];
  }

  private color(c: RGBA): any { return this.ck.Color4f(c[0], c[1], c[2], c[3]); }
  private paint(c: RGBA = [1, 1, 1, 1]): any {
    const p = new this.ck.Paint();
    p.setAntiAlias(true);
    p.setColor(this.color(c));
    if (this.silhouetteMode) {
      p.setColor(this.color([1, 1, 1, c[3]]));
    } else if (this.fillOverride) {
      p.setShader(this.fillOverride);
      p.setAlphaf(Math.max(0, Math.min(1, c[3] * this.fillOverrideAlpha)));
    }
    return p;
  }

  private detectSpatial3D(scene: Scene): boolean {
    if (scene.depthOrder) return true;
    const animNonZero = (a: Anim | undefined, idx: number): boolean => {
      if (!a) return false;
      if (idx < a.value.length && a.value[idx] !== 0) return true;
      return a.keys.some((k) => idx < k.v.length && k.v[idx] !== 0);
    };
    for (const l of scene.layers) {
      if (l.tag === 'camera' || l.tag === 'model') return true;
      if (animNonZero(l.transform.tilt, 0) || animNonZero(l.transform.tilt, 1) || animNonZero(l.transform.location, 2)) return true;
      if (l.innerScene && this.detectSpatial3D(l.innerScene)) return true;
    }
    return false;
  }

  private activeAtAnyTag(layer: Layer, ms: number): boolean {
    if (layer.hidden) return false;
    if (layer.end > layer.start) return ms >= layer.start && ms <= layer.end;
    return ms >= layer.start;
  }

  private localMat4(layer: Layer, u: number, timeMs: number): DOMMatrix {
    const tr = layer.transform;
    const delta = this.motion(layer, timeMs);
    const loc0 = evalAnim(tr.location, 0, u, 0) + delta.x;
    const loc1 = evalAnim(tr.location, 1, u, 0) + delta.y;
    const loc2 = evalAnim(tr.location, 2, u, 0) + delta.z;
    const rot = evalAnim(tr.rotation, 0, u, 0) + delta.rotation;
    let sx = evalAnim(tr.scale, 0, u, 1) * delta.scaleX * delta.stretchX;
    let sy = evalAnim(tr.scale, 1, u, sx) * delta.scaleY * delta.stretchY;
    const flip = this.flipScale(layer, u);
    sx *= flip[0]; sy *= flip[1];
    const pvx = evalAnim(tr.pivot, 0, u, 0), pvy = evalAnim(tr.pivot, 1, u, 0);
    const tx = evalAnim(tr.tilt, 0, u, 0), ty = evalAnim(tr.tilt, 1, u, 0);
    const skx = Math.tan(deg(evalAnim(tr.skew, 0, u, 0))) + delta.skewX;
    const sky = Math.tan(deg(evalAnim(tr.skew, 1, u, 0)));
    let m = new DOMMatrix().translateSelf(loc0, loc1, loc2);
    m = m.multiply(new DOMMatrix().rotateAxisAngleSelf(0, 0, 1, rot));
    if (Math.abs(tx) > 1e-5 || Math.abs(ty) > 1e-5) {
      m = m.multiply(new DOMMatrix().rotateAxisAngleSelf(0, 1, 0, -ty).rotateAxisAngleSelf(1, 0, 0, -tx));
    }
    m = m.multiply(new DOMMatrix([1, sky, skx, 1, 0, 0]));
    m = m.multiply(new DOMMatrix().scaleSelf(sx, sy, 1));
    m = m.multiply(new DOMMatrix().translateSelf(-pvx, -pvy, 0));
    return m;
  }

  private localMatrix2DMat(layer: Layer, u: number, timeMs: number): DOMMatrix {
    const m = this.localMat(layer, u, timeMs);
    return new DOMMatrix([m[0], m[1], m[2], m[3], m[4], m[5], 0, 1]);
  }

  private lensMatrix(width: number, height: number, fov: number, ortho: boolean): DOMMatrix {
    const half = Math.max(0.1, Math.min(179.9, fov)) * 0.5 * Math.PI / 180;
    const focal = Math.max(width, height) / (2 * Math.tan(half));
    const mx = width / 2, my = height / 2;
    const c = focal;
    // Row-major matrices from AbsentMotion camera.cpp Lens().
    const rows = ortho
      ? [focal, 0, 0, mx * c, 0, focal, 0, my * c, 0, 0, 1, 0, 0, 0, 0, c]
      : [focal, 0, mx, 0, 0, focal, my, 0, 0, 0, 1, 0, 0, 0, 1, 0];
    const col: number[] = [];
    for (let cc = 0; cc < 4; cc++) for (let rr = 0; rr < 4; rr++) col.push(rows[rr * 4 + cc]);
    return new DOMMatrix(col);
  }

  private cameraFx(layer: Layer, timeMs: number): { blur: number; fog: RGBA | null } {
    const cam = this.activeCamera;
    if (!cam || layer.ignoreCamera || cam === layer || !cam.camera) return { blur: 0, fog: null };
    const c = cam.camera;
    const ct = this.localU(cam, timeMs);
    const lz = evalAnim(layer.transform.location, 2, this.localU(layer, timeMs), 0);
    const cz = evalAnim(cam.transform.location, 2, ct, 0);
    const depth = lz - cz;
    let blur = 0;
    let fog: RGBA | null = null;
    if (c.focusBlur) {
      const strength = evalAnim(c.focusStrength, 0, ct, 0.5);
      const band = evalAnim(c.focusDepth, 0, ct, 100) / 2;
      const outside = Math.abs(depth - evalAnim(c.focusDistance, 0, ct, 500)) - band;
      blur = Math.max(0, strength * outside * 0.1);
    }
    if (c.fog) {
      const nearZ = evalAnim(c.fogNear, 0, ct, 0), farZ = evalAnim(c.fogFar, 0, ct, 500);
      const amount = farZ > nearZ ? Math.max(0, Math.min(1, (depth - nearZ) / (farZ - nearZ))) : depth >= nearZ ? 1 : 0;
      if (amount > 0) {
        const col = animColor(c.fogColor, ct, [1, 1, 1, 1]);
        fog = [col[0], col[1], col[2], col[3] * amount];
      }
    }
    return { blur, fog };
  }

  private focalForCamera(ct: number): number {
    const cam = this.activeCamera;
    const fov = cam?.camera ? evalAnim(cam.camera.fov, 0, ct, 60) : 60;
    const half = Math.max(0.1, Math.min(179.9, fov)) * 0.5 * Math.PI / 180;
    return Math.max(this.scene.width, this.scene.height) / (2 * Math.tan(half));
  }

  private renderAlphaMask(layer: Layer, u: number, timeMs: number, parent2d: Mat, localWorld: Mat): { img: any; surf: any } | null {
    const ck = this.ck;
    let surf: any = null;
    try {
      surf = this.acquireSurface(this.bw, this.bh);
      if (!surf) return null;
      const off = surf.getCanvas();
      off.clear(ck.Color4f(0, 0, 0, 0));
      const prevCanvas = this.canvasCk, prevSupp = this.suppressProj4, prevSil = this.silhouetteMode;
      this.canvasCk = off; this.suppressProj4 = true; this.silhouetteMode = true;
      try {
        off.save(); off.concat(dom(parent2d)); off.concat(dom(localWorld));
        this.drawText(layer, u, timeMs);
        off.restore();
      } finally {
        this.canvasCk = prevCanvas; this.suppressProj4 = prevSupp; this.silhouetteMode = prevSil;
      }
      const img = surf.makeImageSnapshot();
      return { img, surf };
    } catch {
      if (surf) { try { surf.delete(); } catch { } }
      return null;
    }
  }

  private concatLayerMatrix(c: any, layer: Layer, M: Mat, u: number, timeMs: number) {
    if (!this.suppressProj4 && this.projResolver) {
      const p = this.projResolver(layer, timeMs);
      if (p) {
        const e: Mat = [p.m11, p.m12, p.m21, p.m22, p.m41, p.m42];
        let diff = 0;
        for (let i = 0; i < 6; i++) diff += Math.abs(M[i] - e[i]);
        if (diff < 1e-3) { c.concat(p); return; }
      }
    }
    c.concat(dom(M));
    if (!this.scene3d) {
      const tilt = this.tiltDom(layer, u);
      if (tilt) c.concat(tilt);
    }
  }

  private localMat(layer: Layer, t: number, timeMs: number): Mat {
    const tr = layer.transform;
    const delta = this.motion(layer, timeMs);
    const loc0 = evalAnim(tr.location, 0, t, 0) + delta.x, loc1 = evalAnim(tr.location, 1, t, 0) + delta.y;
    let rot = deg(evalAnim(tr.rotation, 0, t, 0) + delta.rotation);
    let sx = evalAnim(tr.scale, 0, t, 1) * delta.scaleX * delta.stretchX;
    let sy = evalAnim(tr.scale, 1, t, sx) * delta.scaleY * delta.stretchY;
    const flip = this.flipScale(layer, t);
    sx *= flip[0]; sy *= flip[1];
    const pvx = evalAnim(tr.pivot, 0, t, 0), pvy = evalAnim(tr.pivot, 1, t, 0);
    const ph = this.findEffect(layer, ['parenthelper']);
    if (ph) {
      const axis = Math.round(evalAnim(ph.props.autoRotate, 0, t, 0));
      if (axis === 1 || axis === 2) {
        const [w, h] = this.layerSize(layer, t);
        const across = Math.abs(w * sx), along = Math.abs(h * sy);
        const narrow = across <= along;
        const radius = Math.min(across, along) / 2 + evalAnim(ph.props.radiusAdjust, 0, t, 0) * Math.abs(narrow ? sx : sy);
        if (Math.abs(radius) > 1e-3) {
          const roll = (axis === 1 ? loc0 : loc1) / radius * 180 / (Math.PI / 2);
          if (Number.isFinite(roll)) rot += deg(roll);
        }
      }
    }
    const skx = Math.tan(deg(evalAnim(tr.skew, 0, t, 0))) + delta.skewX;
    const sky = Math.tan(deg(evalAnim(tr.skew, 1, t, 0)));
    const cos = Math.cos(rot), sin = Math.sin(rot);
    let m: Mat = [1, 0, 0, 1, loc0, loc1];
    m = mul(m, [cos, sin, -sin, cos, 0, 0]);
    m = mul(m, [1, sky, skx, 1, 0, 0]);
    m = mul(m, [sx, 0, 0, sy, 0, 0]);
    m = mul(m, [1, 0, 0, 1, -pvx, -pvy]);
    return m;
  }

  private parentHelperMat(parent: Mat, e: Effect, u: number): Mat {
    const scaleMode = Math.round(evalAnim(e.props.scaleMode, 0, u, 0));
    const rotateMode = Math.round(evalAnim(e.props.rotateMode, 0, u, 0));
    const scaleW = evalAnim(e.props.scaleWeight, 0, u, 1);
    const rotateW = evalAnim(e.props.rotateWeight, 0, u, 1);
    const tx = parent[4], ty = parent[5];
    const rot = Math.atan2(parent[1], parent[0]);
    const sx = Math.hypot(parent[0], parent[1]);
    const det = parent[0] * parent[3] - parent[1] * parent[2];
    const sy = sx > 1e-9 ? det / sx : Math.hypot(parent[2], parent[3]);
    const pulled = (mode: number, weight: number, neutral: number, value: number): number =>
      mode === 1 ? neutral : mode === 2 ? neutral + (value - neutral) * weight : value;
    const nsx = pulled(scaleMode, scaleW, 1, sx);
    const nsy = pulled(scaleMode, scaleW, 1, sy);
    const nrot = pulled(rotateMode, rotateW, 0, rot * 180 / Math.PI) * Math.PI / 180;
    const cos = Math.cos(nrot), sin = Math.sin(nrot);
    return [cos * nsx, sin * nsx, -sin * nsy, cos * nsy, tx, ty];
  }

  private flipScale(layer: Layer, u: number): [number, number] {
    for (const e of layer.effects) {
      if (e.hidden) continue;
      const id = effName(e.id);
      if (!id.startsWith('flip')) continue;
      if (usesGenericSkSL(e)) continue;
      const angle = evalAnim(e.props.angle, 0, u, 0);
      if (!Number.isFinite(angle)) continue;
      const axis = Math.round(evalAnim(e.props.axis, 0, u, 0));
      const c = Math.cos(deg(angle));
      return axis === 1 ? [1, c] : [c, 1];
    }
    return [1, 1];
  }

  private motion(layer: Layer, timeMs: number): MotionDelta {
    const key = `${layer.id}:${timeMs.toFixed(4)}`;
    const hit = this.motionCache.get(key);
    if (hit) return hit;
    const d = applyMotion(layer, timeMs);
    this.motionCache.set(key, d);
    return d;
  }

  private steppedTime(layer: Layer, timeMs: number): number {
    const span = layer.end - layer.start;
    if (!(span > 0)) return timeMs;
    for (const e of layer.effects) {
      if (e.hidden || effName(e.id) !== 'timequant') continue;
      const u0 = Math.max(0, Math.min(1, (timeMs - layer.start) / span));
      const fps = effectParamScalar(e, 'stepsPerSecond', 0, u0, effectParamScalar(e, 'fps', 0, u0, 5));
      if (!(fps > 0)) return timeMs;
      return layer.start + Math.floor((timeMs + 0.999 - layer.start) * fps / 1000) * 1000 / fps;
    }
    return timeMs;
  }

  private localU(layer: Layer, timeMs: number): number {
    const span = layer.end - layer.start;
    if (!(span > 0)) return 0;
    return Math.max(0, Math.min(1, (this.steppedTime(layer, timeMs) - layer.start) / span));
  }

  private isActive(layer: Layer, timeMs: number): boolean {
    if (layer.hidden) return false;
    if (layer.tag === 'nullobj' || layer.tag === 'audio' || layer.tag === 'camera' || layer.tag === 'light') return false;
    if (layer.blending === 'mask') return false;
    if (layer.end > layer.start) return timeMs >= layer.start && timeMs <= layer.end;
    return timeMs >= layer.start;
  }

  draw(timeMs: number, playing: boolean) {
    this.ensureSurface();
    const c = this.canvasCk;
    this.timeMs = timeMs;
    let lowest: Layer | null = null, active: Layer | null = null;
    for (const l of this.scene.layers) {
      if (l.tag !== 'camera') continue;
      if (!lowest) lowest = l;
      if (this.activeAtAnyTag(l, timeMs)) active = l;
    }
    this.activeCamera = active || lowest;
    this.motionCache.clear();
    const bg = parseHexColor(this.scene.bgcolor);
    c.save();
    c.clear(this.color(bg));
    c.restore();
    try {
      this.drawLayers(this.scene.layers, timeMs, this.base, playing, 0, false);
    } finally {
      this.surface.flush();
      if (this.postFlushCleanup.length) {
        const fns = this.postFlushCleanup.splice(0);
        for (const fn of fns) { try { fn(); } catch { } }
      }
    }
  }

  private drawLayers(layers: Layer[], timeMs: number, parentMat: Mat, playing: boolean, depth: number, shuttered: boolean, outer4: DOMMatrix | null = null) {
    if (depth > 8 || !layers.length) return;
    const c = this.canvasCk;
    const byId = new Map<string, Layer>();
    for (const l of layers) byId.set(l.id, l);
    const cache = new Map<string, Mat>();
    const c4Cache = new Map<string, DOMMatrix>();
    const chain4 = (layer: Layer, ms: number, d = 0): DOMMatrix => {
      const key = `${ms.toFixed(3)}:${layer.id}`;
      const hit = c4Cache.get(key);
      if (hit) return hit;
      let m = this.localMat4(layer, this.localU(layer, ms), ms);
      if (layer.parent && d < 16) {
        const parent = byId.get(layer.parent);
        if (parent) m = chain4(parent, ms, d + 1).multiply(m);
      } else if (outer4) {
        m = outer4.multiply(m);
      }
      c4Cache.set(key, m);
      return m;
    };
    const proj4 = (layer: Layer, ms: number): DOMMatrix => {
      const W = chain4(layer, ms);
      const cam = layer.ignoreCamera ? null : this.activeCamera;
      const cw = this.scene.width, ch = this.scene.height;
      if (cam) {
        const camW = chain4(cam, ms);
        const fov = cam.camera ? evalAnim(cam.camera.fov, 0, this.localU(cam, ms), 60) : 60;
        const lens = this.lensMatrix(cw, ch, fov, !!cam.camera?.orthographic);
        return lens.multiply(camW.inverse()).multiply(W);
      }
      const lens = this.lensMatrix(cw, ch, 60, false);
      const defEye = new DOMMatrix().translateSelf(cw / 2, ch / 2, -this.focalFor60());
      return lens.multiply(defEye.inverse()).multiply(W);
    };
    const flat2 = (p: DOMMatrix): Mat => [p.m11, p.m12, p.m21, p.m22, p.m41, p.m42];
    const worldAt = (layer: Layer, ms: number, d = 0): Mat => {
      const key = `${ms.toFixed(3)}:${layer.id}`;
      const hit = cache.get(key);
      if (hit) return hit;
      let m: Mat;
      if (this.scene3d) {
        m = flat2(proj4(layer, ms));
      } else {
        m = this.localMat(layer, this.localU(layer, ms), ms);
        if (layer.parent && d < 16) {
          const parent = byId.get(layer.parent);
          if (parent) {
            let pm = worldAt(parent, ms, d + 1);
            const ph = this.findEffect(layer, ['parenthelper']);
            if (ph) pm = this.parentHelperMat(pm, ph, this.localU(layer, ms));
            m = mul(pm, m);
          }
        }
      }
      cache.set(key, m);
      return m;
    };
    let orderedIndices = layers.map((_l, i) => i);
    if (this.scene3d && this.scene.depthOrder) {
      const depths = layers.map((l) => {
        if (!this.activeAtAnyTag(l, timeMs) || l.blending === 'mask') return 0;
        const cam = l.ignoreCamera ? null : this.activeCamera;
        const eyeM = cam ? chain4(cam, timeMs).inverse() : new DOMMatrix().translateSelf(-this.scene.width / 2, -this.scene.height / 2, this.focalFor60());
        const p = eyeM.multiply(chain4(l, timeMs)).transformPoint(new DOMPoint(0, 0, 0, 1));
        return p.z;
      });
      orderedIndices = layers.map((_l, i) => i).sort((a, b) => {
        const za = Number.isFinite(depths[a]) ? depths[a] : 0, zb = Number.isFinite(depths[b]) ? depths[b] : 0;
        return zb !== za ? zb - za : a - b;
      });
    }
    const prevResolver = this.projResolver;
    if (this.scene3d) this.projResolver = proj4;
    c.save();
    c.concat(dom(parentMat));
    for (let k = 0; k < orderedIndices.length; k++) {
      const i = orderedIndices[k];
      const layer = layers[i];
      if (!this.isActive(layer, timeMs)) continue;
      this.drawLayer(layer, i, layers, worldAt, timeMs, playing, depth, shuttered, 1);
    }
    c.restore();
    this.projResolver = prevResolver;
  }

  private focalFor60(): number {
    return Math.max(this.scene.width, this.scene.height) / (2 * Math.tan(Math.PI / 6));
  }

  private drawLayer(
    layer: Layer, index: number, layers: Layer[],
    worldAt: (layer: Layer, ms: number, d?: number) => Mat,
    timeMs: number, playing: boolean, depth: number, shuttered: boolean, alphaScale: number,
  ) {
    const c = this.canvasCk;
    const u = this.localU(layer, timeMs);
    const delta = this.motion(layer, timeMs);
    const opacity = Math.max(0, Math.min(1, evalAnim(layer.transform.opacity, 0, u, 1) * delta.opacity * alphaScale));
    if (opacity <= 0.001) return;

    if (!shuttered) {
      const mb = this.motionBlur(layer, u);
      if (mb && mb.tune > 0 && (mb.position || mb.scale || mb.rotation)) {
        const open = (1000 / Math.max(1, this.scene.fps)) * mb.tune;
        const m0 = worldAt(layer, timeMs - open / 2), m1 = worldAt(layer, timeMs + open / 2);
        const steady = Math.abs(m0[0] - m1[0]) + Math.abs(m0[1] - m1[1]) + Math.abs(m0[2] - m1[2]) + Math.abs(m0[3] - m1[3]) + Math.abs(m0[4] - m1[4]) + Math.abs(m0[5] - m1[5]) < 1e-3;
        if (!steady) {
          const n = this.env.skslPerf?.tier === 'slow' ? 3 : (mb.tune > 2 ? 8 : 6);
          for (let k = 0; k < n; k++) {
            const when = timeMs + open / 2 - open * (1 - (k + 0.5) / n);
            this.drawLayer(layer, index, layers, worldAt, when, playing, depth, true, alphaScale / n);
          }
          return;
        }
      }
      const sb = this.blurEffect(layer, u);
      if (sb) {
        const n = this.env.skslPerf?.tier === 'slow' ? 4 : 8;
        const M = worldAt(layer, timeMs);
        for (let k = 0; k < n; k++) {
          const t = n > 1 ? k / (n - 1) - 0.5 : 0;
          let cell: Mat = IDENT;
          if (sb.kind === 'spin') { const a = deg(sb.amount * t); cell = [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0]; }
          else { const sc = 1 + sb.amount * t; cell = [sc, 0, 0, sc, 0, 0]; }
          c.save();
          c.globalAlpha = 1;
          const p = this.paint([1, 1, 1, alphaScale / n]);
          const saved = c.saveLayer(p);
          this.drawContent(layer, mul(M, cell), u, timeMs, playing, depth, delta, true);
          c.restoreToCount(saved);
          p.delete();
          c.restore();
        }
        return;
      }
    }

    let M = worldAt(layer, timeMs);
    const mapEff = this.findEffect(layer, ['movealongpath', 'movealongpath2', 'movealongpath3', 'effect.movealongpath']);
    if (mapEff) {
      const def = getEffectDef('movealongpath');
      const params = def ? resolveEffectParams(mapEff, u, def) : null;
      const progress = params?.get('progress')?.[0] ?? evalAnim(mapEff.props.progress, 0, u, 0);
      const orient = params?.get('orientation')?.[0] ?? evalAnim(mapEff.props.orientation ?? mapEff.props.angle, 0, u, 0);
      const rotateAuto = (params?.get('rotate')?.[0] ?? evalAnim(mapEff.props.rotate ?? mapEff.props.tangent, 0, u, 1)) >= 0.5;
      const off = params?.get('offset') ?? [evalAnim(mapEff.props.offset, 0, u, 0), evalAnim(mapEff.props.offset, 1, u, 0)];
      const pt = this.pathPoint(layers, index, worldAt, timeMs, progress, layer.pathLayer);
      if (pt) {
        const ang = deg(orient + (rotateAuto ? pt.angle : 0));
        const cs = Math.cos(ang), sn = Math.sin(ang);
        const local: Mat = [M[0], M[1], M[2], M[3], 0, 0];
        M = mul([cs, sn, -sn, cs, pt.x + off[0], pt.y + off[1]], local);
      }
    }
    const scatterEff = this.findEffect(layer, ['scatterfield', 'shapefield']);
    if (scatterEff) {
      const ok = this.drawScatterField(layer, index, layers, worldAt, timeMs, playing, depth, u, M, scatterEff);
      if (ok) return;
    }
    const repeatPathEff = this.findEffect(layer, ['repeatalongpath', 'repeat.path']);
    if (repeatPathEff) {
      const ok = this.drawRepeatAlongPath(layer, index, layers, worldAt, timeMs, playing, depth, u, M, repeatPathEff);
      if (ok) return;
    }
    c.save();

    const alphaMaskLayers: Layer[] = [];
    for (let j = index + 1; j < layers.length && layers[j].blending === 'mask'; j++) {
      const m = layers[j];
      if (m.blending !== 'mask' || m.hidden || (m.tag !== 'shape' && m.tag !== 'drawing' && m.tag !== 'text')) continue;
      if (m.end > m.start && (timeMs < m.start || timeMs > m.end)) continue;
      const mu = this.localU(m, timeMs);
      if (m.tag === 'text' && m.text) { alphaMaskLayers.push(m); continue; }
      const geom = this.shapeGeometry(m, mu);
      const mp = this.xfPath(geom.path, worldAt(m, timeMs));
      if (geom.evenOdd) mp.setFillType(this.ck.FillType.EvenOdd);
      c.clipPath(mp, this.ck.ClipOp.Intersect, true);
      geom.path.delete(); mp.delete();
    }

    if (layer.clippingMask) {
      let baseLayer: Layer | undefined;
      for (let j = index - 1; j >= 0; j--) {
        const m = layers[j];
        if (!m.clippingMask && m.blending !== 'mask' && !m.hidden) { baseLayer = m; break; }
      }
      if (baseLayer) {
        const geom = this.shapeGeometry(baseLayer, this.localU(baseLayer, timeMs));
        const cp = this.xfPath(geom.path, worldAt(baseLayer, timeMs));
        if (geom.evenOdd) cp.setFillType(this.ck.FillType.EvenOdd);
        c.clipPath(cp, this.ck.ClipOp.Intersect, true);
        geom.path.delete(); cp.delete();
      }
    }

    const wipe = this.wipe(layer, u);
    if (wipe) {
      const wp = this.xfPath(this.wipePath(layer, u, wipe), M);
      c.clipPath(wp, this.ck.ClipOp.Intersect, true);
      wp.delete();
    }
    const dp = this.drawingProgressClip(layer, u);
    if (dp) {
      const p = this.xfPath(dp, M);
      c.clipPath(p, this.ck.ClipOp.Intersect, true);
      p.delete(); dp.delete();
    }

    const blendName = BLEND_NAMES[(layer.blending || '').toLowerCase().replace(/[^a-z]/g, '')];
    const cf = this.buildColorFilter(layer, u);
    const inf = this.buildImageFilter(layer, u);
    const alphaMul = this.alphaMul(layer, u);
    const totalAlpha = opacity * alphaMul;
    const alphaMaskImages: { img: any; surf: any }[] = [];
    if (alphaMaskLayers.length && this.currentSurface) {
      const tm = Array.from(c.getTotalMatrix());
      const parent2d: Mat = [tm[0], tm[3], tm[1], tm[4], tm[2], tm[5]];
      for (const ml of alphaMaskLayers) {
        const img = this.renderAlphaMask(ml, this.localU(ml, timeMs), timeMs, parent2d, worldAt(ml, timeMs));
        if (img) alphaMaskImages.push(img as { img: any; surf: any });
      }
    }
    const cfx = this.scene3d ? this.cameraFx(layer, timeMs) : { blur: 0, fog: null as RGBA | null };
    let camBlurFilter: any = null;
    if (cfx.blur > 0.05) {
      try { camBlurFilter = this.ck.ImageFilter.MakeBlur(cfx.blur, cfx.blur, this.ck.TileMode.Clamp, inf || null); } catch { camBlurFilter = null; }
    }
    const needsLayer = totalAlpha < 0.999 || !!blendName || !!cf || !!inf || !!camBlurFilter || (!!cfx.fog && cfx.fog[3] > 0) || alphaMaskImages.length > 0;
    let layerPaint: any = null;
    let saved = 0;
    if (needsLayer) {
      layerPaint = new this.ck.Paint();
      layerPaint.setAlphaf(totalAlpha);
      if (blendName) layerPaint.setBlendMode(this.ck.BlendMode[blendName] || this.ck.BlendMode.SrcOver);
      if (cf) layerPaint.setColorFilter(cf);
      if (camBlurFilter) layerPaint.setImageFilter(camBlurFilter);
      else if (inf) layerPaint.setImageFilter(inf);
      saved = c.saveLayer(layerPaint);
    }

    const prevCtx = this.textContext;
    this.textContext = { layers, index, worldAt: (l, ms) => worldAt(l, ms), timeMs };
    try {
      const tile = this.tileEffect(layer, u);
      const repeat = this.repeatEffect(layer, u);
      let drew = false;
      if (tile) drew = this.drawTiled(layer, M, u, timeMs, playing, depth, tile, shuttered);
      else if (repeat) drew = this.drawRepeated(layer, M, u, timeMs, playing, depth, repeat, delta, shuttered);
      else drew = this.drawContent(layer, M, u, timeMs, playing, depth, delta, shuttered);
      if (drew) this.drawOverlays(layer, u);
      if (cfx.fog && cfx.fog[3] > 0) {
        const fp = this.paint(cfx.fog);
        fp.setBlendMode(this.ck.BlendMode.SrcATop);
        c.drawRect(this.ck.XYWHRect(0, 0, this.scene.width, this.scene.height), fp);
        fp.delete();
      }
    } finally {
      this.textContext = prevCtx;
    }

    if (alphaMaskImages.length) {
      const cm = Array.from(c.getTotalMatrix());
      const cur: Mat = [cm[0], cm[3], cm[1], cm[4], cm[2], cm[5]];
      const inv = this.inverseMat(cur);
      for (const mi of alphaMaskImages) {
        const mp = this.paint([1, 1, 1, 1]);
        mp.setBlendMode(this.ck.BlendMode.DstIn);
        c.save();
        if (inv) c.concat(dom(inv));
        c.drawImageRectOptions(mi.img, this.ck.XYWHRect(0, 0, mi.img.width(), mi.img.height()), this.ck.XYWHRect(0, 0, mi.img.width(), mi.img.height()), this.ck.FilterMode.Linear, this.ck.MipmapMode.None, mp);
        c.restore();
        mp.delete();
      }
    }
    if (needsLayer) c.restoreToCount(saved);
    if (alphaMaskImages.length) {
      const masks = alphaMaskImages.slice();
      this.postFlushCleanup.push(() => {
        for (const mi of masks) { try { mi.img.delete(); } catch { } }
        for (const mi of masks) this.releaseSurface(mi.surf);
      });
    }
    if (camBlurFilter) camBlurFilter.delete();
    if (layerPaint) layerPaint.delete();
    if (cf) cf.delete();
    if (inf) inf.delete();
    c.restore();
  }

  private xfPath(path: any, m: Mat): any {
    const pb = new this.ck.PathBuilder();
    pb.addPath(path, [m[0], m[2], m[4], m[1], m[3], m[5]]);
    const out = pb.detach();
    pb.delete();
    return out;
  }

  private findEffect(layer: Layer, names: string[]): Effect | null {
    for (const e of layer.effects) {
      if (e.hidden) continue;
      const s = effShort(e.id);
      if (names.includes(s)) return e;
    }
    return null;
  }

  private stripMat(M: Mat): Mat { return [M[0], M[1], M[2], M[3], 0, 0]; }

  private pathPoint(layers: Layer[], index: number, worldAt: (layer: Layer, ms: number, d?: number) => Mat, timeMs: number, frac: number, pathLayerId?: string | null): { x: number; y: number; angle: number } | null {
    const chosen = pathLayerId ? layers.find((l) => l.id === pathLayerId) : undefined;
    if (!chosen && index <= 0) return null;
    const prev = chosen ?? layers[index - 1];
    if (!prev || prev.id === layers[index]?.id || prev.hidden || prev.blending === 'mask') return null;
    try {
      const geom = this.shapeGeometry(prev, this.localU(prev, timeMs));
      const wp = this.xfPath(geom.path, worldAt(prev, timeMs));
      geom.path.delete();
      const iter = new this.ck.ContourMeasureIter(wp, false, 1);
      const measures: any[] = [];
      let total = 0;
      let cm = iter.next();
      while (cm) { const len = cm.length(); measures.push({ cm, len }); total += len; cm = iter.next(); }
      let out: { x: number; y: number; angle: number } | null = null;
      if (total > 0) {
        let at = Math.max(0, Math.min(1, frac)) * total;
        for (const m of measures) {
          if (at <= m.len || m === measures[measures.length - 1]) {
            const pt = m.cm.getPosTan(Math.min(at, m.len));
            out = { x: pt[0], y: pt[1], angle: Math.atan2(pt[3], pt[2]) * 180 / Math.PI };
            break;
          }
          at -= m.len;
        }
      }
      for (const m of measures) { try { m.cm.delete(); } catch { } }
      try { iter.delete(); } catch { }
      wp.delete();
      return out;
    } catch { return null; }
  }

  private drawRepeatAlongPath(layer: Layer, index: number, layers: Layer[], worldAt: (layer: Layer, ms: number, d?: number) => Mat, timeMs: number, playing: boolean, depth: number, u: number, M: Mat, e: Effect): boolean {
    const def = getEffectDef('repeatalongpath');
    const P = def ? resolveEffectParams(e, u, def) : new Map<string, number[]>();
    const val = (n: string, f: number) => P.get(n)?.[0] ?? evalAnim(e.props[n], 0, u, f);
    const count = Math.max(1, Math.min(150, Math.round(val('count', 25))));
    const start = val('start', 0), end = val('end', 1), phase = val('phase', 0);
    const tangent = (P.get('tangent')?.[0] ?? evalAnim(e.props.tangent, 0, u, 1)) >= 0.5;
    const rot = val('rangeRotation', 0), sc = val('rangeScale', 1), opa = Math.max(0, Math.min(1, val('rangeOpacity', 1)));
    const c = this.canvasCk;
    let drew = false;
    for (let k = 0; k < count; k++) {
      const frac = ((count === 1 ? 0 : k / (count - 1)) * (end - start) + start + phase);
      const wrapped = ((frac % 1) + 1) % 1;
      const pt = this.pathPoint(layers, index, worldAt, timeMs, wrapped, layer.pathLayer);
      if (!pt) continue;
      const ang = deg(tangent ? pt.angle + rot * k : rot * k);
      const cs = Math.cos(ang), sn = Math.sin(ang), scl = Math.pow(Math.max(0.01, sc), k);
      const cell: Mat = [cs * scl, sn * scl, -sn * scl, cs * scl, pt.x, pt.y];
      const p = this.paint([1, 1, 1, Math.pow(opa, k)]);
      const saved = c.saveLayer(p);
      const ok = this.drawContent(layer, mul(cell, this.stripMat(M)), u, timeMs, playing, depth + 1, this.motion(layer, timeMs), true);
      c.restoreToCount(saved); p.delete();
      drew = drew || ok;
    }
    return drew;
  }

  private drawScatterField(layer: Layer, _index: number, _layers: Layer[], _worldAt: (layer: Layer, ms: number, d?: number) => Mat, timeMs: number, playing: boolean, depth: number, u: number, M: Mat, e: Effect): boolean {
    const def = getEffectDef('scatterfield');
    const P = def ? resolveEffectParams(e, u, def) : new Map<string, number[]>();
    const val = (n: string, f: number) => P.get(n)?.[0] ?? evalAnim(e.props[n], 0, u, f);
    const count = Math.max(1, Math.min(40, Math.round(val('amount', 10))));
    const density = Math.max(0.01, val('density', 0.3));
    const seed = Math.round(val('seed', 0) * 1000) + (layer.noiseId || layer.idNum || 1);
    const pos = P.get('position') ?? [evalAnim(e.props.position, 0, u, 0), evalAnim(e.props.position, 1, u, 0)];
    const [w, h] = this.layerSize(layer, u);
    const spanX = Math.max(w, 200) / density, spanY = Math.max(h, 200) / density;
    const c = this.canvasCk;
    let drew = false;
    for (let k = 0; k < count; k++) {
      const key = mix64(seed + k * 9973);
      const x = (unit64(key, 0) - 0.5) * spanX + pos[0];
      const y = (unit64(key, 1) - 0.5) * spanY + pos[1];
      const a = (unit64(key, 2) - 0.5) * 360 * val('angleVariance', 1);
      const sc = 1 + (unit64(key, 3) - 0.5) * val('sizeVariance', 0.3);
      const ang = deg(a), cs = Math.cos(ang), sn = Math.sin(ang);
      const cell: Mat = [cs * sc, sn * sc, -sn * sc, cs * sc, x, y];
      const p = this.paint([1, 1, 1, 1 - val('fade', 0) * (0.5 + 0.5 * unit64(key, 4))]);
      const saved = c.saveLayer(p);
      const ok = this.drawContent(layer, mul(cell, this.stripMat(M)), u, timeMs, playing, depth + 1, this.motion(layer, timeMs), true);
      c.restoreToCount(saved); p.delete();
      drew = drew || ok;
    }
    return drew;
  }

  private drawContent(layer: Layer, M: Mat, u: number, timeMs: number, playing: boolean, depth: number, delta: MotionDelta, shuttered: boolean): boolean {
    const gens = this.genericEffects(layer, u);
    if (gens.length) {
      const ok = this.drawWithShaders(layer, gens, M, u, timeMs, playing, depth);
      if (ok) return true;
    }
    return this.drawContentRaw(layer, M, u, timeMs, playing, depth, delta, shuttered);
  }

  private tiltDom(layer: Layer, u: number): DOMMatrix | null {
    const tx = evalAnim(layer.transform.tilt, 0, u, 0);
    const ty = evalAnim(layer.transform.tilt, 1, u, 0);
    if (Math.abs(tx) < 0.01 && Math.abs(ty) < 0.01) return null;
    const d = new DOMMatrix();
    d.m34 = -1 / 1200;
    d.rotateAxisAngleSelf(0, 1, 0, -ty);
    d.rotateAxisAngleSelf(1, 0, 0, -tx);
    return d;
  }

  private layerBackdrop(layer: Layer): Effect | null {
    for (const e of layer.effects) {
      if (e.hidden) continue;
      const id = effName(e.id);
      if (id === 'backdrop' || id === 'lift') return e;
    }
    return null;
  }

  private makeBackdropShader(layer: Layer, M: Mat): any | null {
    let img: any = null, localToImage: DOMMatrix;
    if (this.pendingBackdrop) {
      img = this.pendingBackdrop.img;
      localToImage = this.pendingBackdrop.localToImage;
    } else {
      const surf = this.currentSurface;
      if (!surf) return null;
      try { img = surf.makeImageSnapshot(); } catch { return null; }
      const c = this.canvasCk;
      const tm = Array.from(c.getTotalMatrix());
      const ctm: Mat = [tm[0], tm[3], tm[1], tm[4], tm[2], tm[5]];
      const full = mul(ctm, M);
      localToImage = new DOMMatrix([full[0], full[1], full[2], full[3], full[4], full[5]]);
    }
    const ownImg = !this.pendingBackdrop;
    try {
      const sh = img.makeShaderOptions(this.ck.TileMode.Clamp, this.ck.TileMode.Clamp, this.ck.FilterMode.Linear, this.ck.MipmapMode.None, localToImage);
      if (ownImg) { try { img.delete(); } catch { } }
      return sh;
    } catch { if (ownImg && img) { try { img.delete(); } catch { } } return null; }
  }

  private drawContentRaw(layer: Layer, M: Mat, u: number, timeMs: number, playing: boolean, depth: number, delta: MotionDelta, shuttered: boolean): boolean {
    const bd = this.layerBackdrop(layer);
    if (bd) {
      const shader = this.makeBackdropShader(layer, M);
      if (shader) {
        const mix = Math.max(0, Math.min(1, evalAnim(bd.props.mix, 0, u, 0)));
        const maskToLayer = evalAnim(bd.props.mask, 0, u, 1) >= 0.5;
        let drewBg = false;
        if (maskToLayer) {
          const prevO = this.fillOverride, prevA = this.fillOverrideAlpha;
          this.fillOverride = shader;
          this.fillOverrideAlpha = Math.max(0, 1 - mix);
          drewBg = this.drawLayerBody(layer, M, u, timeMs, playing, depth, delta, shuttered);
          this.fillOverride = prevO;
          this.fillOverrideAlpha = prevA;
        } else {
          const c = this.canvasCk;
          const [w, h] = this.layerSize(layer, u);
          const bp = new this.ck.Paint();
          bp.setAntiAlias(true);
          bp.setShader(shader);
          bp.setAlphaf(Math.max(0, 1 - mix));
          c.save();
          this.concatLayerMatrix(c, layer, M, u, timeMs);
          c.drawRect(this.ck.XYWHRect(-w / 2, -h / 2, w, h), bp);
          c.restore();
          bp.delete();
          drewBg = true;
        }
        let drewMix = false;
        if (mix > 0.001) {
          const c = this.canvasCk;
          const lp = this.paint([1, 1, 1, mix]);
          const saved = c.saveLayer(lp);
          drewMix = this.drawLayerBody(layer, M, u, timeMs, playing, depth, delta, shuttered);
          c.restoreToCount(saved);
          lp.delete();
        }
        shader.delete();
        return drewBg || drewMix;
      }
    }
    return this.drawLayerBody(layer, M, u, timeMs, playing, depth, delta, shuttered);
  }

  private defaultProj4(layer: Layer, M: Mat, timeMs: number): DOMMatrix | null {
    if (this.suppressProj4 || !this.projResolver) return null;
    const p = this.projResolver(layer, timeMs);
    if (!p) return null;
    const e: Mat = [p.m11, p.m12, p.m21, p.m22, p.m41, p.m42];
    let diff = 0;
    for (let i = 0; i < 6; i++) diff += Math.abs(M[i] - e[i]);
    return diff < 1e-3 ? p : null;
  }

  private drawLayerBody(layer: Layer, M: Mat, u: number, timeMs: number, playing: boolean, depth: number, delta: MotionDelta, shuttered: boolean): boolean {
    const c = this.canvasCk;
    let drew = false;
    if (layer.tag === 'embedScene' && layer.innerScene) {
      const p4 = this.defaultProj4(layer, M, timeMs);
      drew = this.drawGroup(layer, M, timeMs, playing, depth, shuttered, p4);
    } else if (layer.tag === 'text') {
      const [tw, th] = this.layerSize(layer, u);
      const grad = layer.gradient && layer.fillType !== 'media' ? this.gradientShader(layer.gradient, tw, th) : null;
      const prevO = this.fillOverride, prevA = this.fillOverrideAlpha;
      if (grad && !this.fillOverride) { this.fillOverride = grad; this.fillOverrideAlpha = 1; }
      c.save(); this.concatLayerMatrix(c, layer, M, u, timeMs);
      drew = this.drawText(layer, u, timeMs);
      if (drew) this.drawGradientOverlay(layer, u);
      c.restore();
      this.fillOverride = prevO;
      this.fillOverrideAlpha = prevA;
      if (grad) grad.delete();
    } else if (layer.tag === 'model') {
      c.save();
      drew = this.drawModel(layer, u, timeMs, M);
      if (drew) this.drawGradientOverlay(layer, u);
      c.restore();
    } else if (layer.tag === 'shape' || layer.tag === 'drawing') {
      c.save(); this.concatLayerMatrix(c, layer, M, u, timeMs);
      drew = this.drawShape(layer, u, timeMs, playing);
      if (layer.paintStrokes.length) this.drawFreehandList(layer.paintStrokes, u, layer);
      if (drew) this.drawGradientOverlay(layer, u);
      c.restore();
    }
    if (this.hasParticles(layer)) {
      c.save(); this.concatLayerMatrix(c, layer, M, u, timeMs);
      const p = this.drawParticles(layer, u, timeMs);
      c.restore();
      drew = drew || p;
    }
    if (drew && !shuttered && delta.echoCount > 0) this.drawEcho(layer, M, timeMs, delta, playing);
    return drew;
  }



  private genericEffects(layer: Layer, _u: number): { effect: Effect; def: EffectDef }[] {
    const out: { effect: Effect; def: EffectDef }[] = [];
    for (const e of layer.effects) {
      if (e.hidden) continue;
      if (!usesGenericSkSL(e)) continue;
      const short = effShort(e.id);
      const def = getEffectDef(targetNameFor(e.id)) ?? getEffectDef(short);
      if (!def || !def.sksl) continue;
      out.push({ effect: e, def });
    }
    return out;
  }

  private synthImage(kind: string, w: number, h: number, params: Map<string, number[]>): any | null {
    const cacheKey = kind === 'pal'
      ? `pal:${(params.get('color1') ?? []).map((v) => v.toFixed(3)).join(',')}:${(params.get('color2') ?? []).map((v) => v.toFixed(3)).join(',')}`
      : kind;
    const cached = this.synthCache.get(cacheKey);
    if (cached) return cached;
    if (kind === 'extent' || kind === 'glyphs') {
      const cv = document.createElement('canvas'); cv.width = 2; cv.height = 2;
      const cx = cv.getContext('2d'); if (!cx) return null;
      cx.fillStyle = '#fff'; cx.fillRect(0, 0, 2, 2);
      const img = this.ck.MakeImageFromCanvasImageSource(cv);
      this.synthCache.set(cacheKey, img);
      return img;
    }
    const cv = document.createElement('canvas');
    if (kind === 'pal') {
      cv.width = 256; cv.height = 1;
      const cx = cv.getContext('2d'); if (!cx) return null;
      const img = cx.createImageData(256, 1);
      const c1 = params.get('color1') ?? [0, 0, 0, 1];
      const c2 = params.get('color2') ?? [1, 1, 1, 1];
      for (let i = 0; i < 256; i++) {
        const t = i / 255;
        img.data[i * 4] = Math.round((c1[0] * (1 - t) + c2[0] * t) * 255);
        img.data[i * 4 + 1] = Math.round((c1[1] * (1 - t) + c2[1] * t) * 255);
        img.data[i * 4 + 2] = Math.round((c1[2] * (1 - t) + c2[2] * t) * 255);
        img.data[i * 4 + 3] = 255;
      }
      cx.putImageData(img, 0, 0);
    } else {
      cv.width = w; cv.height = h;
      const cx = cv.getContext('2d'); if (!cx) return null;
      const bayer = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
      const img = cx.createImageData(w, h);
      for (let i = 0; i < w * h; i++) {
        const v = Math.round(((bayer[i % 16] + 0.5) / 16) * 255);
        img.data[i * 4] = v; img.data[i * 4 + 1] = v; img.data[i * 4 + 2] = v; img.data[i * 4 + 3] = 255;
      }
      cx.putImageData(img, 0, 0);
    }
    const img = this.ck.MakeImageFromCanvasImageSource(cv);
    this.synthCache.set(cacheKey, img);
    return img;
  }

  private definitionImage(defId: string, name: string, file: string): any | null {
    const key = `${defId}:${name}:${file}`;
    const hit = effectImageCache.get(key);
    if (hit) return hit;
    if (this.defImageCache.has(key)) return this.defImageCache.get(key) ?? null;
    this.defImageCache.set(key, null);
    fetch(`/effects/${file}`).then((r) => r.arrayBuffer()).then((buf) => {
      const img = this.ck.MakeImageFromEncoded(new Uint8Array(buf));
      if (img) { this.defImageCache.set(key, img); effectImageCache.set(key, img); }
    }).catch(() => { });
    return null;
  }

  private runtimeFor(def: EffectDef): any | null {
    if (this.runtimeCache.has(def.id)) return this.runtimeCache.get(def.id) ?? null;
    let sksl = def.sksl.replace(/\bsample\s*\(\s*([A-Za-z_]\w*)\s*,/g, '$1.eval(');
    let failed = '';
    let rt: any = null;
    try { rt = this.ck.RuntimeEffect.Make(sksl, (err: string) => { failed = err; }); } catch (err) { failed = String(err); }
    if (!rt) console.warn('SkSL effect failed', def.id, failed.slice(0, 160));
    this.runtimeCache.set(def.id, rt);
    return rt;
  }

  private drawWithShaders(layer: Layer, gens: { effect: Effect; def: EffectDef }[], M: Mat, u: number, timeMs: number, playing: boolean, depth: number): boolean {
    const ck = this.ck;
    const c = this.canvasCk;
    const [w, h] = this.layerSize(layer, u);
    if (!(w > 0) || !(h > 0)) return false;
    let pad = Math.max(64, Math.max(w, h) * 0.3);
    if (gens.some((g) => /^(box|cube|starprism|spherize|tunnel|hollowbox|pyramid|octahedron|torus|ellipsoid|cylinder|ring|heart|star|cross|lightning)/.test(effShort(g.effect.id)))) {
      pad = Math.max(pad, Math.max(w, h) * 0.65);
    }
    const left = -w / 2 - pad, top = -h / 2 - pad;
    const bw = w + pad * 2, bh = h + pad * 2;
    const viewScale = Math.hypot(this.base[0], this.base[1]) || 1;
    const layerScale = Math.hypot(M[0], M[1]) || 1;
    const screenMax = Math.max(256, Math.min(1400, Math.round(Math.max(this.bw, this.bh) * 1.25)));
    let s = Math.max(0.05, Math.min(1, screenMax / Math.max(bw, bh), viewScale * layerScale * 1.4));
    if (gens.some((g) => /clouds/i.test(effShort(g.effect.id)))) s = Math.min(s, CLOUD_SKSL_MAX_SIDE / Math.max(bw, bh));
    const skp = this.env.skslPerf;
    if (skp) s = Math.min(s, skp.maxSide / Math.max(bw, bh), Math.sqrt(skp.maxPixels / (bw * bh)));
    const iw = Math.max(1, Math.ceil(bw * s)), ih = Math.max(1, Math.ceil(bh * s));
    const needsBackdrop = gens.some((g) => g.def.children.some((c) => c === 'backdrop' || c === 'below'));
    const prevSurface = this.currentSurface;
    let backdropImg: any = null;
    let backdropLocal: DOMMatrix | null = null;
    if (needsBackdrop && prevSurface) {
      try { backdropImg = prevSurface.makeImageSnapshot(); } catch { backdropImg = null; }
      if (backdropImg) {
        const tm = Array.from(c.getTotalMatrix());
        const ctm: Mat = [tm[0], tm[3], tm[1], tm[4], tm[2], tm[5]];
        const full = mul(ctm, M);
        backdropLocal = new DOMMatrix([full[0], full[1], full[2], full[3], full[4], full[5]]);
      }
    }
    let curSurf = this.acquireSurface(iw, ih);
    if (!curSurf) { if (backdropImg) { try { backdropImg.delete(); } catch { } } return false; }
    const surf = curSurf;
    let img: any = null;
    try {
      let off = surf.getCanvas();
      off.clear(ck.Color4f(0, 0, 0, 0));
      const prevCanvas = this.canvasCk;
      this.canvasCk = off;
      this.currentSurface = surf;
      try {
        off.save();
        off.concat(dom([s, 0, 0, s, -left * s, -top * s]));
        const delta = this.motion(layer, timeMs);
        const prevPending = this.pendingBackdrop;
        if (backdropImg && backdropLocal) this.pendingBackdrop = { img: backdropImg, localToImage: backdropLocal };
        const prevSupp = this.suppressProj4;
        this.suppressProj4 = true;
        try {
          this.drawContentRaw(layer, IDENT, u, timeMs, playing, depth + 1, delta, true);
        } finally {
          this.suppressProj4 = prevSupp;
          this.pendingBackdrop = prevPending;
        }
        off.restore();
      } finally {
        this.canvasCk = prevCanvas;
        this.currentSurface = prevSurface;
      }
      img = surf.makeImageSnapshot();

      const timeSec = Math.max(0, (timeMs - layer.start) / 1000);
      const duration = Math.max(0, (layer.end - layer.start) / 1000);
      // Offscreen `coord` is in shader pixels [0..iw]x[0..ih]; `layer` is the local layer size (unscaled),
      // and toLayer maps shader coords to top-left-origin layer coords [0..w]x[0..h] as AbsentMotion expects.
      const toLayerMat = [1 / s, 0, 0, 0, 1 / s, 0, left + w / 2, top + h / 2, 1];
      const fromLayerMat = [s, 0, 0, 0, s, 0, -((left + w / 2) * s), -((top + h / 2) * s), 1];
      const rotRad = Math.atan2(M[1], M[0]), cr = Math.cos(rotRad), sr = Math.sin(rotRad);
      const orient = [cr, sr, 0, -sr, cr, 0, 0, 0, 1];
      let backdropMatrix: DOMMatrix | null = null;
      if (backdropImg) {
        const tm = Array.from(c.getTotalMatrix());
        const ctm: Mat = [tm[0], tm[3], tm[1], tm[4], tm[2], tm[5]];
        const full = mul(ctm, M);
        backdropMatrix = new DOMMatrix([full[0] / s, full[1] / s, full[2] / s, full[3] / s, full[0] * left + full[2] * top + full[4], full[1] * left + full[3] * top + full[5]]);
      }
      for (const gen of gens) {
         const rt = this.runtimeFor(gen.def); 
        if (!rt) continue;
        const params = resolveEffectParams(gen.effect, u, gen.def);
        const total = rt.getUniformFloatCount();
        const uniforms = new Float32Array(total);
        const nU = rt.getUniformCount();
        for (let i = 0; i < nU; i++) {
          const name = rt.getUniformName(i);
          const uni = rt.getUniform(i);
          const cnt = uni.columns * uni.rows;
          let vals: number[] | undefined;
          switch (name) {
            case 'size': vals = [iw, ih]; break;
            case 'screen': vals = [-left * s, -top * s, this.scene.width * s, this.scene.height * s]; break;
            case 'time': vals = [timeSec]; break;
            case 'layer': vals = [w, h]; break;
            case 'fromLayer': vals = fromLayerMat; break;
            case 'toLayer': vals = toLayerMat; break;
            case 'orient': vals = orient; break;
            case 'duration': vals = [duration]; break;
            case 'pixel': vals = [1]; break;
            case 'visible': vals = [0, 0, iw, ih]; break;
            case 'cropped': vals = [0]; break;
            case 'sourceInset': vals = [0]; break;
            case 'paletteSize': vals = [0]; break;
            case 'paletteSpread': vals = [1]; break;
            case 'beat': vals = [0]; break;
            case 'beatTime': vals = [0]; break;
            case 'beatIndex': vals = [-1]; break;
            case 'glyphCount': case 'glyphColumns': vals = [1]; break;
            case 'glyphCell': vals = [1, 1]; break;
            case 'cycles': vals = [timeSec * (params.get('frequency')?.[0] ?? 0)]; break;
          }
          if (!vals) vals = params.get(name);
          if (!vals) {
            const p = gen.def.params[name];
            if (p) {
              if (p.type === 'color') vals = parseColorDef(p.default);
              else if (p.type === 'point' && Array.isArray(p.default)) vals = [Number(p.default[0]) || 0, Number(p.default[1]) || 0];
              else if (typeof p.default === 'number') vals = [p.default];
            }
          }
          if (!vals) vals = [0];
          for (let k = 0; k < cnt && k < vals.length; k++) uniforms[uni.slot + k] = vals[k];
        }
        const childShaders: any[] = [];
        const passBlurSurfs: any[] = [];
        const releasePassBlurs = () => { for (const b of passBlurSurfs) this.releaseSurface(b); };
        let childOk = true;
        for (const childName of gen.def.children) {
          if (childName === 'image' || childName === 'bright') {
            childShaders.push(img.makeShaderOptions(ck.TileMode.Clamp, ck.TileMode.Clamp, ck.FilterMode.Linear, ck.MipmapMode.None));
          } else if (childName === 'blurred' || childName === 'wide' || childName === 'wider') {
            const mult = childName === 'wide' ? 2 : childName === 'wider' ? 4 : 1;
            const sigma = Math.max(1.5, Math.min(80, (params.get('blur')?.[0] ?? params.get('radius')?.[0] ?? 8) / 2)) * mult;
            const bs = this.acquireSurface(iw, ih);
            if (!bs) { childOk = false; break; }
            passBlurSurfs.push(bs);
            const bc = bs.getCanvas(); bc.clear(ck.Color4f(0, 0, 0, 0));
            const bp = this.paint([1, 1, 1, 1]);
            const bf = ck.ImageFilter.MakeBlur(sigma, sigma, ck.TileMode.Clamp, null);
            if (bf) bp.setImageFilter(bf);
            bc.drawImageRectOptions(img, ck.XYWHRect(0, 0, iw, ih), ck.XYWHRect(0, 0, iw, ih), ck.FilterMode.Linear, ck.MipmapMode.None, bp);
            bp.delete(); if (bf) bf.delete();
            const bImg = bs.makeImageSnapshot();
            const bShader = bImg.makeShaderOptions(ck.TileMode.Clamp, ck.TileMode.Clamp, ck.FilterMode.Linear, ck.MipmapMode.None);
            bImg.delete();
            childShaders.push(bShader);
          } else if (childName === 'backdrop' || childName === 'below') {
            if (!backdropImg) { childOk = false; break; }
            childShaders.push(backdropImg.makeShaderOptions(ck.TileMode.Clamp, ck.TileMode.Clamp, ck.FilterMode.Linear, ck.MipmapMode.None, backdropMatrix ?? undefined));
          } else if (childName === 'palette') {
            const pal = this.synthImage('pal', iw, ih, params);
            if (!pal) { childOk = false; break; }
            childShaders.push(pal.makeShaderOptions(ck.TileMode.Clamp, ck.TileMode.Clamp, ck.FilterMode.Linear, ck.MipmapMode.None));
          } else if (childName === 'thresholds') {
            const thr = this.synthImage('thresholds', 4, 4, params);
            if (!thr) { childOk = false; break; }
            childShaders.push(thr.makeShaderOptions(ck.TileMode.Repeat, ck.TileMode.Repeat, ck.FilterMode.Nearest, ck.MipmapMode.None));
          } else if (childName === 'extent' || childName === 'glyphs') {
            const ext = this.synthImage(childName, 2, 2, params);
            if (!ext) { childOk = false; break; }
            childShaders.push(ext.makeShaderOptions(ck.TileMode.Clamp, ck.TileMode.Clamp, ck.FilterMode.Linear, ck.MipmapMode.None));
          } else if (gen.def.images[childName]) {
            const tex = this.definitionImage(gen.def.id, childName, gen.def.images[childName]);
            if (!tex) { childOk = false; break; }
            childShaders.push(tex.makeShaderOptions(ck.TileMode.Repeat, ck.TileMode.Repeat, ck.FilterMode.Linear, ck.MipmapMode.None));
          } else { childOk = false; break; }
        }
        if (!childOk) { for (const cs of childShaders) { try { cs.delete(); } catch { } } releasePassBlurs(); continue; }
        let rtShader: any = null;
         try { rtShader = rt.makeShaderWithChildren(uniforms, childShaders); } catch (err) { console.warn('SkSL uniform bind failed', gen.def.id, String(err).slice(0, 120)); }
        for (const cs of childShaders) { try { cs.delete(); } catch { } }
        if (!rtShader) { releasePassBlurs(); continue; }
        const nextSurf = this.acquireSurface(iw, ih);
        if (!nextSurf) { rtShader.delete(); releasePassBlurs(); break; }
        const nc = nextSurf.getCanvas();
        nc.clear(ck.Color4f(0, 0, 0, 0));
        const p = this.paint([1, 1, 1, 1]);
        p.setShader(rtShader);
         nc.drawRect(ck.XYWHRect(0, 0, iw, ih), p); 
        p.delete(); rtShader.delete();
        const nextImg = nextSurf.makeImageSnapshot();
        try { img.delete(); } catch { }
        this.releaseSurface(curSurf);
        releasePassBlurs();
        curSurf = nextSurf;
        img = nextImg;
      }
      c.save();
      const p4 = this.defaultProj4(layer, M, timeMs);
      if (p4) c.concat(p4); else c.concat(dom(M));
      const cp = this.paint([1, 1, 1, 1]);
       c.drawImageRectOptions(img, ck.XYWHRect(0, 0, iw, ih), ck.XYWHRect(left, top, iw / s, ih / s), ck.FilterMode.Linear, ck.MipmapMode.None, cp); 
      cp.delete();
      c.restore();
      return true;
    } finally {
      if (backdropImg) { try { backdropImg.delete(); } catch { } }
      const finalImg = img, doneSurf = curSurf;
      this.postFlushCleanup.push(() => {
        if (finalImg) { try { finalImg.delete(); } catch { } }
        if (doneSurf) this.releaseSurface(doneSurf);
      });
    }
  }

  private hasParticles(layer: Layer): boolean {
    return layer.effects.some((e) => !e.hidden && effShort(e.id) === 'particles');
  }

  private drawParticles(layer: Layer, u: number, timeMs: number): boolean {
    const e = layer.effects.find((x) => !x.hidden && effShort(x.id) === 'particles');
    if (!e) return false;
    const def = getEffectDef('particles');
    const P = def ? resolveEffectParams(e, u, def) : new Map<string, number[]>();
    const v = (name: string, fallback: number, idx = 0): number => {
      const p = P.get(name);
      if (p && Number.isFinite(p[idx])) return p[idx];
      const a = e.props[name];
      if (a && (a.value.length || a.keys.length)) return evalAnim(a, idx, u, fallback);
      return fallback;
    };
    const pick = (name: string, fallback: number, max: number) => Math.max(0, Math.min(max, Math.round(v(name, fallback))));
    const kind = pick('kind', 0, 8), emission = pick('emission', 0, 2), colouring = pick('colorMode', 0, 2);
    const rate = Math.max(0, v('rate', 40)), count = Math.max(0, v('count', 100)), every = Math.max(0, v('every', 0));
    const start = v('start', 0), lifetime = Math.max(0.02, v('lifetime', 10));
    const lifeVar = Math.max(0, Math.min(1, v('lifeVariation', 0.2)));
    const speed = v('speed', 30), speedVar = Math.max(0, Math.min(1, v('speedVariation', 0.5)));
    const direction = v('direction', 90), spread = v('spread', 40);
    const gravity = v('gravity', 300), wind = v('wind', 0), drag = Math.max(0, v('drag', 1.2));
    const swirl = Math.max(0, v('swirl', 18)), swirlSpeed = v('swirlSpeed', 0.25);
    const sizeBase = v('size', 1), sizeVar = Math.max(0, Math.min(1, v('sizeVariation', 0.6)));
    const endSize = Math.max(0, v('endSize', 1)), spin = v('spin', 0), spinVar = Math.max(0, Math.min(1, v('spinVariation', 0.5)));
    const fadeIn = Math.max(0, Math.min(1, v('fadeIn', 0.05))), fadeOut = Math.max(0, Math.min(1, v('fadeOut', 0.15)));
    const twinkle = Math.max(0, Math.min(1, v('twinkle', 0))), colorVar = Math.max(0, Math.min(1, v('colorVariation', 0)));
    const c1 = [v('color', 1, 1) || 1, v('color', 0, 2) || 1, v('color', 0, 3) || 1];
    const c2def = [0x8f / 255, 0xd3 / 255, 1];
    const c2 = [v('color2', c2def[0], 1), v('color2', c2def[1], 2), v('color2', c2def[2], 3)];
    const prewarm = v('prewarm', 1) >= 0.5, depthOn = v('depth', 0) >= 0.5;
    const zSpeed = v('zSpeed', 0), zSpread = v('zSpread', 0), perspective = v('perspective', 1);
    const unit = Math.min(this.scene.width, this.scene.height) / 1080;
    const seed = mix64(mix64(layer.noiseId || layer.idNum || 1) ^ mix64(Math.round(v('seed', 0) * 1000) + 0x51ed27));
    const seconds = Math.max(0, (timeMs - layer.start) / 1000);
    const longest = Math.min(120, lifetime * (1 + lifeVar));
    const from = prewarm ? seconds - longest : Math.max(0, seconds - longest);
    const births: { b: number; key: number }[] = [];
    if (emission === 0) {
      if (rate > 0) {
        const cap = 1500;
        const keep = Math.min(1, cap / (rate * longest));
        const last = Math.floor(seconds * rate);
        for (let k = Math.floor(from * rate) - 1; k <= last; k++) {
          const key = mix64(seed ^ mix64(k));
          const b = (k + unit64(key, 0)) / rate;
          if (b > seconds || b < from) continue;
          if (unit64(key, 1) * rate >= rate * keep) continue;
          births.push({ b, key });
        }
      }
    } else if (emission === 1) {
      const j0 = every > 0 ? Math.max(0, Math.ceil((from - start) / every)) : 0;
      const j1 = every > 0 ? Math.floor((seconds - start) / every) : (seconds >= start && start >= from ? 0 : -1);
      const cap = 1500;
      const share = Math.max(1, cap / Math.max(1, every > 0 ? Math.ceil(longest / every) : 1));
      for (let j = j0; j <= j1; j++) {
        const b = start + j * every;
        const n = Math.min(share, count);
        for (let m = 0; m < n; m++) births.push({ b, key: mix64(seed ^ mix64(j * 0x100000001b3 + m) ^ 0xb5) });
      }
    } else {
      const bpm = Math.max(20, Math.min(400, v('bpm', 120)));
      const p = 60 / bpm; const everyBeat = 1 << pick('beats', 0, 2);
      const k1 = Math.floor(seconds / p);
      for (let k = k1; k >= 0 && births.length < 1500; k -= everyBeat) {
        const b = k * p;
        if (b < from) break;
        const n = Math.min(400, count);
        for (let m = 0; m < n && births.length < 1500; m++) births.push({ b, key: mix64(seed ^ mix64(k * 0x100000001b3 + m) ^ 0xbe) });
      }
      births.sort((a, b) => a.b - b.b);
    }
    const cap = kind === 8 ? 400 : 1500;
    const list: { x: number; y: number; z: number; angle: number; size: number; alpha: number; r: number; g: number; b: number; frame: number }[] = [];
    const gx = wind * unit, gy = gravity * unit;
    const kDrag = Math.min(50, drag), sw = swirl * unit;
    for (const { b, key } of births) {
      const life = Math.max(0.02, lifetime * (1 + lifeVar * (2 * unit64(key, 2) - 1)));
      const age = seconds - b;
      if (!(age >= 0) || age >= life) continue;
      const uLife = age / life;
      const heading = deg(direction + spread * (unit64(key, 5) - 0.5));
      const sp = Math.max(0, speed * (1 + speedVar * (2 * unit64(key, 6) - 1))) * unit;
      const vx = sp * Math.cos(heading), vy = sp * Math.sin(heading);
      let f1: number, f2: number, fade: number;
      if (kDrag * age < 1e-4) { f1 = age - 0.5 * kDrag * age * age; f2 = 0.5 * age * age - kDrag * age * age * age / 6; fade = 1 - kDrag * age; }
      else { fade = Math.exp(-kDrag * age); f1 = (1 - fade) / kDrag; f2 = (age - f1) / kDrag; }
      let x = vx * f1 + gx * f2, y = vy * f1 + gy * f2;
      if (sw > 0 && swirlSpeed !== 0) {
        const radius = sw * (0.5 + unit64(key, 7));
        const wAng = 2 * Math.PI * swirlSpeed * (0.6 + 0.8 * unit64(key, 8)) * (unit64(key, 9) < 0.5 ? -1 : 1);
        const phase = 2 * Math.PI * unit64(key, 10), turn = wAng * age + phase;
        x += radius * (Math.cos(turn) - Math.cos(phase));
        y += radius * (Math.sin(turn) - Math.sin(phase));
      }
      let z = 0, scaleZ = 1;
      if (depthOn) {
        z = zSpread * unit * (2 * unit64(key, 21) - 1) + zSpeed * unit * f1;
        scaleZ = Math.max(0.1, Math.min(10, 1 / Math.max(0.1, 1 + z * perspective / Math.max(1, 1080 * unit))));
        x *= scaleZ; y *= scaleZ;
      }
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      let ang: number;
      if (v('orientation', 0) === 1) ang = Math.atan2(vy, vx);
      else {
        const spn = spin * (1 + spinVar * (2 * unit64(key, 11) - 1)) * (unit64(key, 12) < 0.5 * spinVar ? -1 : 1);
        ang = Math.max(0, Math.min(1, v('randomRotation', 1))) * (unit64(key, 13) - 0.5) * 2 * Math.PI + spn * age * Math.PI / 180;
      }
      let sz = scaleZ * sizeBase * Math.max(0, 1 + sizeVar * (2 * unit64(key, 14) - 1)) * (1 + (endSize - 1) * uLife);
      if (!(sz > 0) || !Number.isFinite(sz)) continue;
      const smooth = (t: number) => { const c2 = Math.max(0, Math.min(1, t)); return c2 * c2 * (3 - 2 * c2); };
      let alpha = (fadeIn > 0 ? smooth(uLife / fadeIn) : 1) * (fadeOut > 0 ? smooth((1 - uLife) / fadeOut) : 1);
      if (twinkle > 0) alpha *= 1 - twinkle * (0.5 + 0.5 * Math.sin(2 * Math.PI * ((1.5 + 2.5 * unit64(key, 15)) * age + unit64(key, 16))));
      if (!(alpha > 0.002)) continue;
      const blendT = colouring === 1 ? unit64(key, 17) : colouring === 2 ? uLife : 0;
      const col = [0, 1, 2].map((i) => Math.max(0, Math.min(1, c1[i] + (c2[i] - c1[i]) * blendT)));
      const frame = kind === 2 ? Math.min(3, Math.floor((1 - Math.abs(Math.cos(2 * Math.PI * ((0.6 + 1.6 * unit64(key, 19)) * age + unit64(key, 20))))) * 4)) : 0;
      list.push({ x: x + v('position', 0, 0), y: y + v('position', 0, 1), z, angle: ang, size: sz, alpha, r: col[0], g: col[1], b: col[2], frame });
    }
    if (depthOn) list.sort((a, b) => b.z - a.z);
    if (!list.length) return false;
    const c = this.canvasCk;
    const blendMode = pick('blend', 0, 2);
    const ckBlend = blendMode === 1 ? this.ck.BlendMode.Plus : blendMode === 2 ? this.ck.BlendMode.Screen : this.ck.BlendMode.SrcOver;
    const baseSize = 36 * unit;
    for (const p of list.slice(-cap)) {
      const col = [p.r, p.g, p.b, Math.max(0, Math.min(1, p.alpha))] as RGBA;
      const paint = this.paint(col);
      paint.setBlendMode(ckBlend);
      const r = baseSize * p.size * (kind === 0 ? 0.25 : kind === 4 ? 0.12 : kind === 3 ? 0.4 : 0.35);
      const m: Mat = [Math.cos(p.angle), Math.sin(p.angle), -Math.sin(p.angle), Math.cos(p.angle), p.x, p.y];
      c.save(); c.concat(dom(m));
      if (kind === 1) {
        paint.setStyle(this.ck.PaintStyle.Stroke); paint.setStrokeWidth(Math.max(1, r * 0.5));
        c.drawLine(-r * 1.6, 0, r * 1.6, 0, paint);
      } else if (kind === 2) {
        c.drawRect(this.ck.XYWHRect(-r, -r * 0.55, r * 2, r * 1.1), paint);
      } else if (kind === 3) {
        paint.setStyle(this.ck.PaintStyle.Stroke); paint.setStrokeWidth(Math.max(1, r * 0.18));
        c.drawCircle(0, 0, r, paint);
      } else if (kind === 5) {
        const pb = new this.ck.PathBuilder();
        pb.moveTo(0, r * 0.75); pb.cubicTo(-r * 1.2, 0, -r * 0.6, -r, 0, -r * 0.35); pb.cubicTo(r * 0.6, -r, r * 1.2, 0, 0, r * 0.75); pb.close();
        const path = pb.detach(); pb.delete(); c.drawPath(path, paint); path.delete();
      } else if (kind === 6) {
        const pb = new this.ck.PathBuilder();
        for (let k = 0; k < 10; k++) { const a = -Math.PI / 2 + k * Math.PI / 5, rr = k % 2 ? r * 0.45 : r; const px = Math.cos(a) * rr, py = Math.sin(a) * rr; if (k) pb.lineTo(px, py); else pb.moveTo(px, py); }
        pb.close(); const path = pb.detach(); pb.delete(); c.drawPath(path, paint); path.delete();
      } else if (kind === 7) {
        const pb = new this.ck.PathBuilder();
        pb.moveTo(0, -r); pb.cubicTo(r, -r * 0.2, r * 0.5, r, 0, r * 0.8); pb.cubicTo(-r * 0.5, r, -r, -r * 0.2, 0, -r); pb.close();
        const path = pb.detach(); pb.delete(); c.drawPath(path, paint); path.delete();
      } else if (kind === 8) {
        const sz = r * 2;
        c.drawRect(this.ck.XYWHRect(-sz / 2, -sz / 2, sz, sz), paint);
      } else {
        c.drawCircle(0, 0, Math.max(0.5, r), paint);
      }
      c.restore();
      paint.delete();
    }
    return true;
  }

  private nestedTime(layer: Layer, timeMs: number, inner: Scene): number {
    const hostFps = Math.max(1, this.scene.fps || 30);
    const innerFps = Math.max(1, inner.fps || hostFps);
    const u = layer.end > layer.start ? (timeMs - layer.start) / (layer.end - layer.start) : 0;
    const fallbackSpeed = layer.speed > 0 ? layer.speed : 1;
    const speed = this.evalSpeedMap(layer.speedMap, u, fallbackSpeed);
    const span = Math.max(0, inner.totalTime);
    if (layer.frameAnim && (layer.frameAnim.value.length || layer.frameAnim.keys.length)) {
      const t = layer.end > layer.start ? Math.max(0, Math.min(1, (timeMs - layer.start) / (layer.end - layer.start))) : 0;
      const frame = evalAnim(layer.frameAnim, 0, t, 0);
      const count = Math.floor(Math.max(0, span) * innerFps / 1000 + 1e-9) + 1;
      const f = Number.isFinite(frame) ? Math.floor(frame + 1e-4) : 0;
      return Math.floor((2 * (f - count * Math.floor(f / count)) + 1) * 500 / innerFps);
    }
    const method = layer.retime || 'off';
    const origin = layer.start - layer.inTime;
    const local = timeMs - origin;
    if (method === 'off') return local * speed;
    const toLastMid = (length: number, fps: number) => {
      const lastFrame = Math.floor(Math.max(0, length) * fps / 1000 + 1e-9);
      return Math.floor((2 * lastFrame + 1) * 500 / fps);
    };
    const sceneEnd = toLastMid(span, innerFps);
    if (method === 'blank') return local < sceneEnd ? Math.round(local) : -1;
    const layerEnd = toLastMid(layer.retimeLength >= 0 ? layer.retimeLength : layer.end - origin, hostFps);
    const inT = Math.max(0, Math.min(sceneEnd, layer.retimeIn));
    const outT = layer.retimeOut > 0 ? Math.max(inT, Math.min(sceneEnd, layer.retimeOut)) : sceneEnd;
    const outroStart = layerEnd - (sceneEnd - outT);
    let t: number;
    if (local >= outroStart) t = outT + (local - outroStart);
    else if (local < inT) t = local;
    else {
      const into = local - inT, room = outroStart - inT, middle = outT - inT;
      if (method === 'stretch') t = inT + (room > 0 ? into * middle / room : into);
      else if (method === 'loop') t = inT + (middle > 0 ? ((into % middle) + middle) % middle : 0);
      else if (method === 'loop-stretch' && middle > 0) {
        const each = room / Math.max(1, Math.round(room / middle));
        t = inT + (each > 0 ? ((into % each) + each) % each : 0) * middle / each;
      } else t = inT + Math.min(into, middle);
    }
    return Math.round(t);
  }

  private evalSpeedMap(a: Anim | undefined, u: number, fallback: number): number {
    if (!a || (!a.value.length && !a.keys.length)) return fallback;
    const v = evalAnim(a, 0, u, fallback);
    return v > 0 && Number.isFinite(v) ? v : fallback;
  }

  private drawGroup(layer: Layer, layerMat: Mat, timeMs: number, playing: boolean, depth: number, shuttered: boolean, layer4: DOMMatrix | null = null): boolean {
    const inner = layer.innerScene;
    if (!inner || depth > 8) return false;
    const innerTime = this.nestedTime(layer, timeMs, inner);
    if (innerTime < 0) return false;
    const c = this.canvasCk;
    const bg = parseHexColor(inner.bgcolor);
    if (layer4) {
      const inner4 = layer4.multiply(new DOMMatrix().translateSelf(-inner.width / 2, -inner.height / 2, 0));
      if (bg[3] > 0.001) {
        c.save(); c.concat(inner4);
        const p = this.paint(bg);
        c.drawRect(this.ck.XYWHRect(0, 0, inner.width, inner.height), p);
        p.delete();
        c.restore();
      }
      this.drawLayers(inner.layers, innerTime, IDENT, playing, depth + 1, shuttered, inner4);
      return true;
    }
    const innerParent = mul(layerMat, [1, 0, 0, 1, -inner.width / 2, -inner.height / 2]);
    if (bg[3] > 0.001) {
      c.save(); c.concat(dom(innerParent));
      const p = this.paint(bg);
      c.drawRect(this.ck.XYWHRect(0, 0, inner.width, inner.height), p);
      p.delete();
      c.restore();
    }
    this.drawLayers(inner.layers, innerTime, innerParent, playing, depth + 1, shuttered, null);
    return true;
  }

  private drawEcho(layer: Layer, M: Mat, timeMs: number, delta: MotionDelta, playing: boolean): boolean {
    const c = this.canvasCk;
    const n = Math.min(12, delta.echoCount);
    const invNow = this.inverseMat(this.localMat(layer, this.localU(layer, timeMs), timeMs));
    const parentM = invNow ? mul(M, invNow) : M;
    for (let i = n; i >= 1; i--) {
      const at = timeMs - (delta.echoSeconds * 1000 * i) / n;
      if (at < layer.start) continue;
      const eu = layer.end > layer.start ? Math.max(0, Math.min(1, (at - layer.start) / (layer.end - layer.start))) : 0;
      const alpha = delta.echoAlpha * (1 - i / (n + 1));
      if (alpha <= 0.01) continue;
      const em = mul(parentM, this.localMat(layer, eu, at));
      const p = this.paint([1, 1, 1, alpha]);
      const saved = c.saveLayer(p);
      if (layer.tag === 'text') { c.save(); c.concat(dom(em)); this.drawText(layer, eu, at); c.restore(); }
      else if (layer.tag === 'shape' || layer.tag === 'drawing') { c.save(); c.concat(dom(em)); this.drawShape(layer, eu, at, playing); c.restore(); }
      else if (layer.tag === 'embedScene') this.drawGroup(layer, em, at, playing, 4, true);
      c.restoreToCount(saved);
      p.delete();
    }
    return true;
  }


  private motionBlur(layer: Layer, u: number): { tune: number; position: boolean; scale: boolean; rotation: boolean } | null {
    for (const e of layer.effects) {
      if (e.hidden) continue;
      const id = effName(e.id);
      if (!id.startsWith('motionblur')) continue;
      const val = (n: string, f: number) => effectParamScalar(e, n, 0, u, f);
      const tune = Math.max(0, Math.min(4, val('tune', val('amount', 1))));
      const bool = (n: string, n2: string) => val(n, val(n2, 1)) >= 0.5;
      return { tune, position: bool('usePos', 'position'), scale: bool('useScale', 'scale'), rotation: bool('useAngle', 'rotation') };
    }
    return null;
  }

  private blurEffect(layer: Layer, u: number): { kind: 'spin' | 'zoom'; amount: number } | null {
    for (const e of layer.effects) {
      if (e.hidden) continue;
      const id = effName(e.id);
      if (usesGenericSkSL(e)) continue;
      if (id.startsWith('spinblur')) {
        const sweep = Math.abs(evalAnim(e.props.angle ?? e.props.sweep, 0, u, 20));
        if (sweep > 0.1) return { kind: 'spin', amount: Math.min(sweep, 360) };
      } else if (id.startsWith('zoomblur')) {
        const z = Math.max(0, Math.min(1, evalAnim(e.props.strength ?? e.props.zoom, 0, u, 0.15)));
        if (z > 0.001) return { kind: 'zoom', amount: z * 2 };
      }
    }
    return null;
  }

  private repeatEffect(layer: Layer, u: number): { kind: string; count: number; pos: [number, number]; angle: number; scale: number; alpha: number; startAngle: number; sweep: number; radius: number; stagger: number } | null {
    for (const e of layer.effects) {
      if (e.hidden) continue;
      const id = effName(e.id);
      if (id !== 'repeat' && id !== 'repeat.line' && id !== 'repeat.grid' && id !== 'repeat.radial' && id !== 'repeat.scatter') continue;
      const val = (n: string, f: number) => effectParamScalar(e, n, 0, u, f);
      const pt = (n: string, fx: number, fy: number): [number, number] => [effectParamScalar(e, n, 0, u, fx), effectParamScalar(e, n, 1, u, fy)];
      const count = Math.max(1, Math.min(150, Math.round(val('count', id === 'repeat' ? 3 : 5))));
      return {
        kind: id, count,
        pos: id === 'repeat' ? pt('offset', 100, 0) : pt('position', 100, 0),
        angle: val('angle', 0), scale: val('scale', 1), alpha: Math.max(0, Math.min(1, val('alpha', 1))),
        startAngle: val('startAngle', 0), sweep: val('sweep', 360), radius: val('radius', 150), stagger: val('stagger', 0),
      };
    }
    return null;
  }

  private drawRepeated(layer: Layer, M: Mat, u: number, timeMs: number, playing: boolean, depth: number, rep: NonNullable<ReturnType<CkRenderer['repeatEffect']>>, delta: MotionDelta, shuttered: boolean): boolean {
    const c = this.canvasCk;
    let drew = false;
    const n = rep.count;
    const pts: Mat[] = [];
    if (rep.kind === 'repeat.radial') {
      for (let i = 0; i < n; i++) {
        const a = deg(rep.startAngle + (n > 1 ? rep.sweep * i / (n - 1) : 0));
        pts.push([1, 0, 0, 1, Math.cos(a) * rep.radius, Math.sin(a) * rep.radius]);
      }
    } else if (rep.kind === 'repeat.grid') {
      const cols = Math.ceil(Math.sqrt(n)), rows = Math.ceil(n / cols);
      for (let i = 0; i < n; i++) {
        const cc = i % cols, rr = Math.floor(i / cols);
        const sx = (cc - (cols - 1) / 2 + (rr % 2 ? rep.stagger : 0)) * rep.pos[0];
        const sy = (rr - (rows - 1) / 2) * rep.pos[1];
        pts.push([1, 0, 0, 1, sx, sy]);
      }
    } else {
      for (let i = 0; i < n; i++) {
        const sx = rep.pos[0] * i, sy = rep.pos[1] * i;
        const a = deg(rep.angle * i);
        const sc = Math.pow(Math.max(0.001, rep.scale), i);
        pts.push([Math.cos(a) * sc, Math.sin(a) * sc, -Math.sin(a) * sc, Math.cos(a) * sc, sx, sy]);
      }
    }
    for (let i = 0; i < pts.length; i++) {
      const a = Math.pow(rep.alpha, i);
      if (a <= 0.003) continue;
      const p = this.paint([1, 1, 1, a]);
      const saved = c.saveLayer(p);
      const ok = this.drawContent(layer, mul(M, pts[i]), u, timeMs, playing, depth + 1, delta, shuttered);
      c.restoreToCount(saved);
      p.delete();
      drew = drew || ok;
    }
    return drew;
  }

  private tileEffect(layer: Layer, u: number): { zoom: number; phase: number; mirror: boolean; vertoffs: boolean; angle: number } | null {
    for (const e of layer.effects) {
      if (e.hidden) continue;
      const id = effName(e.id);
      if (id !== 'tile' && id !== 'tiles') continue;
      if (usesGenericSkSL(e)) continue;
      const val = (n: string, f: number) => effectParamScalar(e, n, 0, u, f);
      return {
        zoom: Math.max(0.005, Math.min(20, val('scale', val('zoom', 1)))),
        phase: val('phase', val('offset', 0)),
        mirror: val('mirror', 1) >= 0.5,
        vertoffs: val('vertoffs', val('vertical', 0)) >= 0.5,
        angle: val('angle', 0),
      };
    }
    return null;
  }

  private drawTiled(layer: Layer, layerMat: Mat, u: number, timeMs: number, playing: boolean, depth: number, tile: NonNullable<ReturnType<CkRenderer['tileEffect']>>, shuttered: boolean): boolean {
    const c = this.canvasCk;
    const inner = layer.innerScene;
    const [sw, sh] = this.layerSize(layer, u);
    const cw = (layer.tag === 'embedScene' && inner ? inner.width : sw) * tile.zoom;
    const ch = (layer.tag === 'embedScene' && inner ? inner.height : sh) * tile.zoom;
    if (!(cw > 0) || !(ch > 0)) return false;
    const tm = Array.from(c.getTotalMatrix());
    const fullM: Mat = [tm[0] * layerMat[0] + tm[3] * layerMat[1], tm[1] * layerMat[0] + tm[4] * layerMat[1], tm[0] * layerMat[2] + tm[3] * layerMat[3], tm[1] * layerMat[2] + tm[4] * layerMat[3], tm[0] * layerMat[4] + tm[3] * layerMat[5] + tm[2], tm[1] * layerMat[4] + tm[4] * layerMat[5] + tm[5]];
    const fDet = fullM[0] * fullM[3] - fullM[1] * fullM[2];
    if (Math.abs(fDet) < 1e-9) return false;
    const inv: Mat = [
      fullM[3] / fDet, -fullM[1] / fDet, -fullM[2] / fDet, fullM[0] / fDet,
      (fullM[2] * fullM[5] - fullM[3] * fullM[4]) / fDet,
      (fullM[1] * fullM[4] - fullM[0] * fullM[5]) / fDet,
    ];
    const pts: [number, number][] = [[0, 0], [this.bw, 0], [this.bw, this.bh], [0, this.bh]].map(([x, y]) => [inv[0] * x + inv[2] * y + inv[4], inv[1] * x + inv[3] * y + inv[5]]);
    let minX = Math.min(...pts.map((p) => p[0])), maxX = Math.max(...pts.map((p) => p[0]));
    let minY = Math.min(...pts.map((p) => p[1])), maxY = Math.max(...pts.map((p) => p[1]));
    if (![minX, maxX, minY, maxY].every(Number.isFinite)) return false;
    const rad = deg(tile.angle), ca = Math.cos(rad), sa = Math.sin(rad);
    let gMinX = Infinity, gMaxX = -Infinity, gMinY = Infinity, gMaxY = -Infinity;
    for (const [x, y] of [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]]) {
      const gx = x * ca + y * sa, gy = -x * sa + y * ca;
      gMinX = Math.min(gMinX, gx); gMaxX = Math.max(gMaxX, gx);
      gMinY = Math.min(gMinY, gy); gMaxY = Math.max(gMaxY, gy);
    }
    const phaseX = tile.phase * cw, phaseY = tile.phase * ch;
    const c0 = Math.floor((gMinX - phaseX) / cw) - 1, c1 = Math.ceil((gMaxX - phaseX) / cw) + 1;
    const r0 = Math.floor((gMinY - phaseY) / ch) - 1, r1 = Math.ceil((gMaxY - phaseY) / ch) + 1;
    if (c1 - c0 > 48 || r1 - r0 > 48) return false;
    const delta = this.motion(layer, timeMs);
    let drew = false;
    const cellW = layer.tag === 'embedScene' && inner ? inner.width : sw;
    const cellH = layer.tag === 'embedScene' && inner ? inner.height : sh;
    for (let row = r0; row <= r1; row++) {
      for (let col = c0; col <= c1; col++) {
        let gx = col * cw + phaseX, gy = row * ch + phaseY;
        if (tile.vertoffs && (((row % 2) + 2) % 2 === 1)) gx += cw / 2;
        const rx = gx * ca - gy * sa, ry = gx * sa + gy * ca;
        const sx = tile.mirror && (((col % 2) + 2) % 2 === 1) ? -1 : 1;
        const sy = tile.mirror && (((row % 2) + 2) % 2 === 1) ? -1 : 1;
        const cell: Mat = [ca * sx, sa * sx, -sa * sy, ca * sy, rx, ry];
        const T = mul(layerMat, cell);
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const [px, py] of [[-cellW / 2, -cellH / 2], [cellW / 2, -cellH / 2], [cellW / 2, cellH / 2], [-cellW / 2, cellH / 2]]) {
          const dx = tm[0] * (T[0] * px + T[2] * py + T[4]) + tm[3] * (T[1] * px + T[3] * py + T[5]) + tm[2];
          const dy = tm[1] * (T[0] * px + T[2] * py + T[4]) + tm[4] * (T[1] * px + T[3] * py + T[5]) + tm[5];
          x0 = Math.min(x0, dx); x1 = Math.max(x1, dx); y0 = Math.min(y0, dy); y1 = Math.max(y1, dy);
        }
        if (x1 < 0 || x0 > this.bw || y1 < 0 || y0 > this.bh) continue;
        const ok = this.drawContent(layer, T, u, timeMs, playing, depth + 1, delta, shuttered);
        drew = drew || ok;
      }
    }
    return drew;
  }

  private wipe(layer: Layer, u: number): { start: number; p: number; angle: number } | null {
    for (const e of layer.effects) {
      if (e.hidden) continue;
      const id = effName(e.id);
      if (id !== 'wipe2' && id !== 'wipe') continue;
      if (usesGenericSkSL(e)) continue;
      const val = (n: string, f: number) => effectParamScalar(e, n, 0, u, f);
      const start = val('start', 0), end = val('end', 1), angle = val('angle', 90);
      const p = Math.max(0, Math.min(1, end - start));
      if (p >= 0.999) return null;
      return { start, p, angle };
    }
    return null;
  }

  private wipePath(layer: Layer, u: number, wipe: { start: number; p: number; angle: number }): any {
    const [w, h] = this.layerSize(layer, u);
    const hw = Math.max(w, 200) / 2, hh = Math.max(h, 200) / 2;
    const rad = deg(wipe.angle), dx = Math.cos(rad), dy = Math.sin(rad);
    const corners: [number, number][] = [[-hw * 3, -hh * 3], [hw * 3, -hh * 3], [hw * 3, hh * 3], [-hw * 3, hh * 3]];
    const projs = corners.map(([x, y]) => x * dx + y * dy);
    const min = Math.min(...projs), max = Math.max(...projs);
    const lo = min + wipe.start * (max - min), hi = min + (wipe.start + wipe.p) * (max - min);
    let poly = clipPoly(corners, dx, dy, lo, true);
    poly = clipPoly(poly, dx, dy, hi, false);
    const pb = new this.ck.PathBuilder();
    if (poly.length) {
      pb.moveTo(poly[0][0], poly[0][1]);
      for (let i = 1; i < poly.length; i++) pb.lineTo(poly[i][0], poly[i][1]);
      pb.close();
    }
    const out = pb.detach(); pb.delete();
    return out;
  }

  private drawingProgressClip(layer: Layer, u: number): any | null {
    for (const e of layer.effects) {
      if (e.hidden) continue;
      const id = effName(e.id);
      if (id !== 'drawing.progress' && id !== 'drawingprogress') continue;
      const val = (n: string, f: number) => effectParamScalar(e, n, 0, u, f);
      let start = val('start', 0), end = val('end', 1);
      if (end > 1.01 || start > 1.01) { start /= 100; end /= 100; }
      start = Math.max(0, Math.min(1, start)); end = Math.max(0, Math.min(1, end));
      if (start <= 0 && end >= 1) return null;
      const [w, h] = this.layerSize(layer, u);
      const hw = Math.max(w, 200), hh = Math.max(h, 200);
      const pb = new this.ck.PathBuilder();
      pb.addRect(this.ck.XYWHRect(hw * (start - 0.5), -hh, hw * Math.max(0, end - start), hh * 2));
      const out = pb.detach(); pb.delete();
      return out;
    }
    return null;
  }

  private alphaMul(layer: Layer, u: number): number {
    let a = 1;
    for (const e of layer.effects) {
      if (e.hidden || usesGenericSkSL(e)) continue;
      const id = effName(e.id);
      const val = (n: string, f: number) => effectParamScalar(e, n, 0, u, f);
      if (id === 'fade' || id === 'opacity') {
        const v = val('opacity', 1);
        a *= Math.max(0, Math.min(1, v > 2 ? v / 100 : v));
      } else if (id === 'blink' || id === 'blink2') {
        const freq = Math.max(0, val('freq', val('frequency', 2)));
        const sec = (u * (layer.end - layer.start)) / 1000;
        if (freq > 0 && ((sec * freq) % 1) >= 0.5) a *= 0;
      } else if (id === 'flicker' || id === 'flicker2') {
        const speed = Math.max(0, val('freq', val('speed', 7)));
        const mag = Math.max(0, Math.min(1, val('mag', val('intensity', 0.75))));
        const sec = (u * (layer.end - layer.start)) / 1000;
        const w = wave(sec * speed + val('seed', 0), val('basis', 1));
        a *= Math.max(0, 1 - mag * (0.5 - 0.5 * w));
      }
    }
    return Math.max(0, Math.min(1, a));
  }

  private buildColorFilter(layer: Layer, u: number): any | null {
    let m: number[] | null = null;
    const apply = (cm: number[]) => { m = m ? cmMul(cm, m) : cm; };
    for (const e of layer.effects) {
      if (e.hidden || usesGenericSkSL(e)) continue;
      const id = effName(e.id);
      const val = (n: string, f: number) => effectParamScalar(e, n, 0, u, f);
      switch (id) {
        case 'exposure': {
          const ev = Math.max(-5, Math.min(5, val('exposure', val('stops', 0))));
          if (Math.abs(ev) > 0.001) apply(cmBrightness(2 ** ev));
          const gamma = Math.max(0.1, Math.min(10, val('gamma', 1)));
          const offset = val('offset', 0);
          if (Math.abs(gamma - 1) > 0.001) apply(cmContrast(gamma));
          if (Math.abs(offset) > 0.001) apply([1, 0, 0, 0, offset, 0, 1, 0, 0, offset, 0, 0, 1, 0, offset, 0, 0, 0, 1, 0]);
          break;
        }
        case 'satvib':
        case 'saturationvibrance': {
          const sat = val('saturation', 1), vib = val('vib', val('vibrance', 1));
          const total = (sat - 1) + (vib - 1);
          if (Math.abs(total) > 0.001) apply(cmSaturate(Math.max(0, 1 + total)));
          break;
        }
        case 'brightnesscontrast':
        case 'brightcont':
        case 'brightcont2': {
          const b = val('brightness', 0), cc = val('contrast', 0);
          if (Math.abs(b) > 0.001) apply(cmBrightness(Math.max(0, 1 + b)));
          if (Math.abs(cc) > 0.001) apply(cmContrast(Math.max(0, 1 + cc)));
          break;
        }
        case 'huesaturation':
        case 'hueshift':
        case 'hsl': {
          const hue = val('hue', val('hueshift', 0)), sat = val('saturation', 0);
          if (Math.abs(hue) > 0.01) apply(cmHue(hue));
          if (Math.abs(sat) > 0.001) apply(cmSaturate(Math.max(0, 1 + sat)));
          break;
        }
        case 'invert': { const amt = Math.max(0, Math.min(1, val('amount', 1))); if (amt > 0.001) apply(cmInvert(amt)); break; }
        case 'grayscale':
        case 'desaturate': { const amt = Math.max(0, Math.min(1, val('amount', 1))); if (amt > 0.001) apply(cmSaturate(1 - amt)); break; }
        case 'sepia': { const amt = Math.max(0, Math.min(1, val('amount', 1))); if (amt > 0.001) apply(cmSepia(amt)); break; }
        case 'colortemperature':
        case 'temperature': {
          const t = val('temperature', 0);
          if (Math.abs(t) > 0.001) {
            const k = Math.max(-1, Math.min(1, t));
            apply([1 + 0.12 * k, 0, 0, 0, 0, 0, 1 + 0.03 * k, 0, 0, 0, 0, 0, 1 - 0.14 * k, 0, 0, 0, 0, 0, 1, 0]);
            apply(cmSepia(Math.min(1, Math.abs(k) * 0.25)));
          }
          break;
        }
        case 'colorize':
        case 'colortint':
        case 'tint': {
          const amount = Math.max(0, Math.min(1, val('amount', 0.5)));
          if (amount > 0.001) {
            const c = this.fxColor(e, u, ['tint', 'color'], [1, 0.5, 0.5, 1]);
            apply(cmTint([c[0], c[1], c[2]], amount * c[3] * 0.6));
          }
          break;
        }
        case 'threshold': {
          const amt = Math.max(0, Math.min(1, val('threshold', val('level', 0.5))));
          apply(cmContrast(1 + amt * 8)); apply(cmBrightness(1.2 - amt * 0.4));
          break;
        }
        case 'posterize': {
          const lv = Math.max(2, Math.min(64, val('stepCount', val('levels', 8))));
          apply(cmContrast(lv / 8)); apply(cmSaturate(0.6 + lv / 32));
          break;
        }
      }
    }
    if (!m) return null;
    return this.ck.ColorFilter.MakeMatrix(m);
  }

  private fxColor(e: Effect, u: number, names: string[], fallback: RGBA): RGBA {
    for (const n of names) {
      const c = effectParamColor(e, n, u);
      if (c && c.length >= 4) return [c[0], c[1], c[2], c[3]];
    }
    for (const n of names) {
      const a = e.props[n];
      if (a && (a.value.length || a.keys.length)) return animColor(a, u, fallback);
    }
    return fallback;
  }

  private buildImageFilter(layer: Layer, u: number): any | null {
    let chain: any = null;
    const compose = (f: any) => {
      if (!f) return;
      chain = chain ? this.ck.ImageFilter.MakeCompose(f, chain) : f;
    };
    for (const e of layer.effects) {
      if (e.hidden || usesGenericSkSL(e)) continue;
      const id = effName(e.id);
      const val = (n: string, f: number) => effectParamScalar(e, n, 0, u, f);
      if (id === 'blur' || id === 'gaussianblur' || id === 'boxblur' || id === 'boxblur2' || id === 'boxblur3' || id === 'fastboxblur' || id === 'lensblur' || id === 'lensblur2' || id === 'lensblurobs') {
        let sigma = 0;
        if (id === 'gaussianblur') sigma = Math.max(0, val('strength', 0.15) * 196 / 3);
        else if (id.startsWith('boxblur') || id === 'fastboxblur') sigma = Math.max(0, val('strength', 1) * 329 / 3);
        else sigma = Math.max(0, val('radius', val('blur', val('strength', 0))));
        if (sigma > 0.05) {
          const f = this.ck.ImageFilter.MakeBlur(Math.min(sigma, 200), Math.min(sigma, 200), this.ck.TileMode.Clamp, null);
          if (f) compose(f);
        }
      } else if (id === 'dropshadow' || id === 'shadow' || id === 'dropshadow.custom') {
        const x = val('x', evalAnim(e.props.position, 0, u, 0));
        const y = val('y', evalAnim(e.props.position, 1, u, 0));
        const sigma = Math.max(0, val('blur', val('strength', 0)) * 40 / 3);
        const c = this.fxColor(e, u, ['color', 'colorshadow'], [0, 0, 0, 1]);
        const alpha = Math.max(0, Math.min(1, val('opacity', val('alpha', 1)) * c[3]));
        const f = this.ck.ImageFilter.MakeDropShadow(x, y, sigma, sigma, this.ck.Color4f(c[0], c[1], c[2], alpha), null);
        if (f) compose(f);
      } else if (id === 'outline' || id === 'glow' || id === 'softglow' || id === 'lightglow' || id === 'deepglow' || id === 'darkglow') {
        const r = Math.max(0, val('radius', val('blur', val('strength', 4))));
        if (r > 0.05) {
          const c = this.fxColor(e, u, ['color'], [1, 1, 1, 1]);
          const f = this.ck.ImageFilter.MakeDropShadow(0, 0, Math.min(r / 2, 100), Math.min(r / 2, 100), this.ck.Color4f(c[0], c[1], c[2], 0.55 * c[3]), null);
          if (f) compose(f);
        }
      }
    }
    const sh = layer.shadow;
    if (sh && sh.enabled && sh.direction) {
      const sigma = Math.max(0, evalAnim(sh.size, 0, u, 4)) * 0.5;
      const col = animColor(sh.color, u, [0, 0, 0, 1]);
      const op = Math.max(0, Math.min(1, evalAnim(sh.opacity, 0, u, 1)));
      const dx = evalAnim(sh.offset, 0, u, 3), dy = evalAnim(sh.offset, 1, u, 3);
      const f = this.ck.ImageFilter.MakeDropShadow(dx, dy, sigma, sigma, this.ck.Color4f(col[0], col[1], col[2], col[3] * op), null);
      if (f) compose(f);
    }
    return chain;
  }

  private ckImage(res: MediaResource, timeMs: number, layer: Layer): any | null {
    if (res.kind === 'image' && res.image) {
      const hit = this.imageCache.get(res.image);
      if (hit) return hit;
      try {
        const img = this.ck.MakeImageFromCanvasImageSource(res.image);
        this.imageCache.set(res.image, img);
        return img;
      } catch { return null; }
    }
    if (res.kind === 'video' && res.video && res.video.readyState >= 2) {
      const v = res.video;
      const target = Math.max(0, (timeMs - layer.start + layer.inTime) / 1000 * layer.speed);
      if (Math.abs(v.currentTime - target) > 0.08) {
        const max = Number.isFinite(v.duration) ? Math.max(0, v.duration - 0.02) : target;
        try { v.currentTime = Math.min(max, target); } catch { }
      }
      const vw = v.videoWidth || res.width || 1280, vh = v.videoHeight || res.height || 720;
      const cv = this.videoCanvas || (this.videoCanvas = document.createElement('canvas'));
      if (cv.width !== vw || cv.height !== vh) { cv.width = vw; cv.height = vh; }
      const cx = cv.getContext('2d');
      if (!cx) return null;
      cx.drawImage(v, 0, 0, vw, vh);
      if (this.videoImage) { try { this.videoImage.delete(); } catch { } }
      this.videoImage = this.ck.MakeImageFromCanvasImageSource(cv);
      return this.videoImage;
    }
    return null;
  }

  private keyedImage(res: MediaResource, layer: Layer, u: number): any | null {
    let keyEff: Effect | null = null, kind = '';
    for (const e of layer.effects) {
      if (e.hidden) continue;
      const id = effName(e.id);
      if (id === 'chromakey' || id === 'chromakey-adv' || id === 'lumakey' || id === 'lumakey2' || id === 'lumakey3') { keyEff = e; kind = id.startsWith('luma') ? 'luma' : 'chroma'; break; }
    }
    if (!keyEff || !res.image) return this.ckImage(res, this.timeMs, layer);
    const val = (n: string, f: number) => effectParamScalar(keyEff!, n, 0, u, f);
    const key = kind === 'chroma'
      ? `c:${val('threshold', 0.2).toFixed(3)}:${val('feather', val('softness', 0.1)).toFixed(3)}:${val('invert', 0)}:${this.fxColor(keyEff, u, ['keyColor', 'color', 'key'], [1, 0, 1, 1]).map((x) => x.toFixed(2)).join(',')}`
      : `l:${val('threshold', 0.5).toFixed(3)}:${val('feather', val('softness', 0.05)).toFixed(3)}:${val('invert', 0)}`;
    let cache = this.keyedCache.get(res.image);
    if (!cache) { cache = new Map(); this.keyedCache.set(res.image, cache); }
    const hit = cache.get(key);
    if (hit) return hit;
    const src = res.image as ImageBitmap | HTMLImageElement;
    const iw = res.width || (src as HTMLImageElement).naturalWidth || (src as ImageBitmap).width;
    const ih = res.height || (src as HTMLImageElement).naturalHeight || (src as ImageBitmap).height;
    if (!(iw > 0) || !(ih > 0)) return this.ckImage(res, this.timeMs, layer);
    const cv = document.createElement('canvas');
    cv.width = iw; cv.height = ih;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    if (!cx) return this.ckImage(res, this.timeMs, layer);
    cx.drawImage(src, 0, 0, iw, ih);
    try {
      const imgData = cx.getImageData(0, 0, iw, ih);
      const d = imgData.data;
      if (kind === 'chroma') {
        const kc = this.fxColor(keyEff, u, ['keyColor', 'color', 'key'], [1, 0, 1, 1]);
        const kr = kc[0], kg = kc[1], kb = kc[2];
        const tol = Math.max(0, Math.min(1, val('threshold', 0.2)));
        const soft = Math.max(0.001, Math.abs(val('feather', val('softness', 0.1))));
        const inv = val('invert', 0) >= 0.5;
        for (let i = 0; i < d.length; i += 4) {
          const dr = d[i] / 255 - kr, dg = d[i + 1] / 255 - kg, db = d[i + 2] / 255 - kb;
          const dist = Math.sqrt((dr * dr + dg * dg + db * db) / 3);
          let a = Math.max(0, Math.min(1, (dist - tol) / soft));
          if (inv) a = 1 - a;
          d[i + 3] = Math.round(d[i + 3] * a);
        }
      } else {
        const thr = Math.max(0, Math.min(1, val('threshold', 0.5)));
        const soft = Math.max(0.001, Math.abs(val('feather', val('softness', 0.05))));
        const inv = val('invert', 0) >= 0.5;
        for (let i = 0; i < d.length; i += 4) {
          const luma = (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255;
          let a = Math.max(0, Math.min(1, (luma - thr) / soft));
          if (inv) a = 1 - a;
          d[i + 3] = Math.round(d[i + 3] * a);
        }
      }
      cx.putImageData(imgData, 0, 0);
    } catch { return this.ckImage(res, this.timeMs, layer); }
    const ckImg = this.ck.MakeImageFromCanvasImageSource(cv);
    cache.set(key, ckImg);
    return ckImg;
  }

  private pixelBlock(layer: Layer, u: number, w: number, h: number): number | null {
    for (const e of layer.effects) {
      if (e.hidden || usesGenericSkSL(e)) continue;
      const id = effName(e.id);
      if (id === 'pixelate' || id === 'pixelate2') {
        const size = effectParamScalar(e, 'size', 0, u, effectParamScalar(e, 'blockSize', 0, u, 20));
        if (size > 0.5) return size;
      } else if (id === 'mosaic') {
        const size = effectParamScalar(e, 'size', 0, u, effectParamScalar(e, 'count', 0, u, 10));
        if (size > 0.5) return Math.max(w, h) / Math.max(1, Math.min(500, size));
      }
    }
    return null;
  }

  private drawImageCover(img: any, iw: number, ih: number, x: number, y: number, w: number, h: number, mode: string, crop: [number, number, number, number] | null, paint: any, nearest = false) {
    if (!iw || !ih) return;
    let sx = 0, sy = 0, sw = iw, sh = ih;
    if (crop) {
      sx = Math.max(0, crop[0]) * iw; sy = Math.max(0, crop[1]) * ih;
      sw = Math.max(1, (Math.min(1, crop[2]) - Math.max(0, crop[0]))) * iw;
      sh = Math.max(1, (Math.min(1, crop[3]) - Math.max(0, crop[1]))) * ih;
    }
    let dx = x, dy = y, dw = w, dh = h;
    if (mode !== 'stretch') {
      const fit = mode === 'fit' || mode === 'contain';
      const scale = fit ? Math.min(w / sw, h / sh) : Math.max(w / sw, h / sh);
      dw = sw * scale; dh = sh * scale;
      dx = x + (w - dw) / 2; dy = y + (h - dh) / 2;
    }
    this.canvasCk.drawImageRectOptions(
      img, this.ck.XYWHRect(sx, sy, sw, sh), this.ck.XYWHRect(dx, dy, dw, dh),
      nearest ? this.ck.FilterMode.Nearest : this.ck.FilterMode.Linear, this.ck.MipmapMode.None, paint,
    );
  }

  private layerSize(layer: Layer, u: number): [number, number] {
    const size = layer.props.size;
    if (size && (size.value.length || size.keys.length)) {
      const w = evalAnim(size, 0, u, 100) * 2, h = evalAnim(size, 1, u, w / 2) * 2;
      return [Math.abs(w), Math.abs(h)];
    }
    if (layer.tag === 'text' && layer.text) {
      const txt = layer.text;
      const lines = Math.max(1, txt.content.split(/\n/).length);
      return [txt.wrapWidth || 512, txt.size * lines * txt.lineSpacing];
    }
    if (layer.tag === 'embedScene' && layer.innerScene) return [layer.innerScene.width, layer.innerScene.height];
    return [200, 200];
  }

  private shapeGeometry(layer: Layer, u: number): { path: any; evenOdd: boolean; w: number; h: number } {
    const [w, h] = this.layerSize(layer, u);
    const hw = w / 2, hh = h / 2;
    const pb = new this.ck.PathBuilder();
    const pathOf = (build: (b: any) => void) => { const b = new this.ck.PathBuilder(); build(b); return b.detach(); };
    if (layer.outline) {
      let exclude = false;
      for (const cc of layer.outline.contours) {
        if (cc.exclude) exclude = true;
        if (cc.d) {
          const p = this.ck.Path.MakeFromSVGString(cc.d);
          if (p) { pb.addPath(p); p.delete(); }
        } else if (cc.knots && cc.knots.length) {
          const pts = cc.knots.map((k) => ({
            p: [evalAnim(k.p, 0, u, 0), evalAnim(k.p, 1, u, 0)],
            inn: [evalAnim(k.in, 0, u, 0), evalAnim(k.in, 1, u, 0)],
            out: [evalAnim(k.out, 0, u, 0), evalAnim(k.out, 1, u, 0)],
          }));
          pb.moveTo(pts[0].p[0], pts[0].p[1]);
          const count = pts.length;
          const segs = cc.closed ? count : count - 1;
          for (let i = 0; i < segs; i++) {
            const a = pts[i], b = pts[(i + 1) % count];
            pb.cubicTo(a.p[0] + a.out[0], a.p[1] + a.out[1], b.p[0] + b.inn[0], b.p[1] + b.inn[1], b.p[0], b.p[1]);
          }
          if (cc.closed) pb.close();
        }
      }
      const path = pb.detach(); pb.delete();
      if (layer.outline.evenOdd || exclude) path.setFillType(this.ck.FillType.EvenOdd);
      return { path, evenOdd: layer.outline.evenOdd || exclude, w, h };
    }
    const P = (name: string, fx: number, fy: number): [number, number] => {
      const a = layer.props[name];
      if (!a || (!a.value.length && !a.keys.length)) return [fx, fy];
      return [evalAnim(a, 0, u, fx), evalAnim(a, 1, u, fy)];
    };
    const N = (name: string, f: number) => evalAnim(layer.props[name], 0, u, f);
    const s = layer.shape;
    const poly = (pts: [number, number][], closed = true) => {
      if (!pts.length) return;
      pb.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) pb.lineTo(pts[i][0], pts[i][1]);
      if (closed) pb.close();
    };
    const polar = (r: number, degrees: number): [number, number] => { const a = deg(degrees); return [r * Math.cos(a), -r * Math.sin(a)]; };
    if (s === '.circle' || s === '.ellipse' || s === '.oval') {
      pb.addOval(this.ck.LTRBRect(-hw, -hh, hw, hh));
    } else if (s === '.roundrect' || s === '.rr' || s === 'roundedrect' || s === '.stamp') {
      const r = Math.max(0, Math.min(N('cornerRadius', 25), hw, hh));
      pb.addRRect(this.ck.RRectXY(this.ck.LTRBRect(-hw, -hh, hw, hh), r, r));
    } else if (s === '.plus') {
      const stem = Math.max(0, Math.min(N('stemSize', 50) / 2, hw, hh));
      poly([[-stem, -hh], [stem, -hh], [stem, -stem], [hw, -stem], [hw, stem], [stem, stem], [stem, hh], [-stem, hh], [-stem, stem], [-hw, stem], [-hw, -stem], [-stem, -stem]]);
    } else if (s === '.triangle') poly([P('p1', -100, 100), P('p2', 0, -100), P('p3', 100, 100)], N('closed', 1) !== 0);
    else if (s === '.quad') poly([P('p1', -100, -100), P('p2', 50, -100), P('p3', 100, 100), P('p4', -100, 100)], N('closed', 1) !== 0);
    else if (s === '.penta') poly([P('p1', -100, -100), P('p2', 0, -100), P('p3', 0, 0), P('p4', 100, 100), P('p5', -100, 100)], N('closed', 1) !== 0);
    else if (s === '.line') poly([P('p1', -100, 100), P('p2', 100, -100)], false);
    else if (s === '.poly') {
      const sides = Math.max(3, Math.min(360, Math.round(N('sideCount', 6))));
      const r = N('radius', 100), off = N('offsetAngle', 0);
      const pts: [number, number][] = [];
      for (let k = 0; k < sides; k++) pts.push(polar(r, 90 + off + k * 360 / sides));
      poly(pts);
    } else if (s === '.star') {
      const points = Math.max(3, Math.min(180, Math.round(N('pointCount', 5))));
      const outer = N('outerRadius', 100), inner = N('innerRadius', 50), off = N('offsetAngle', 0);
      const pts: [number, number][] = [];
      for (let k = 0; k < points * 2; k++) pts.push(polar(k % 2 === 0 ? outer : inner, 90 + off + k * 180 / points));
      poly(pts);
    } else if (s === '.multifoil') {
      const points = Math.max(3, Math.min(180, Math.round(N('pointCount', 5))));
      const outer = N('outerRadius', 100), inner = N('innerRadius', 50), off = N('offsetAngle', 0);
      const half = 180 / points, handle = inner * Math.PI / points;
      const start = polar(inner, 90 + off - half);
      pb.moveTo(start[0], start[1]);
      for (let k = 0; k < points; k++) {
        const a = 90 + off + k * 2 * half;
        const tip = polar(outer, a), before = polar(inner, a - half), after = polar(inner, a + half), along = polar(handle, a + 90);
        pb.cubicTo(before[0], before[1], tip[0] - along[0], tip[1] - along[1], tip[0], tip[1]);
        pb.cubicTo(tip[0] + along[0], tip[1] + along[1], after[0], after[1], after[0], after[1]);
      }
      pb.close();
    } else if (s === '.arc' || s === '.pie') {
      const r = N('radius', 100);
      const start = N('startAngle', s === '.pie' ? 45 : 0), end = N('endAngle', 90);
      let sweep = ((start - end) % 360 + 360) % 360;
      sweep = -sweep;
      const p0 = polar(r, start);
      if (s === '.pie') { pb.moveTo(0, 0); pb.lineTo(p0[0], p0[1]); } else pb.moveTo(p0[0], p0[1]);
      arcToBuilder(pb, r, r, start, sweep);
      if (s === '.pie' || N('closed', 0) !== 0) pb.close();
    } else if (s === '.moon') {
      const r = N('radius', 100), offset = N('offset', 250);
      const cut = Math.max(-1, Math.min(1, 1 - offset / 500)) * r;
      pb.moveTo(0, -r);
      arcToBuilder(pb, r, r, 90, 180);
      arcToBuilder(pb, cut, r, 270, -180);
      pb.close();
    } else if (s === '.teardrop') {
      const radius = N('radius', 100), tail = N('tail', 200), squeeze = Math.max(N('squeeze', 2.5), 0.01), tipHalf = N('tailWidth', 0);
      const cx = radius / squeeze, cy = -tail / squeeze, k = 0.5522848;
      pb.moveTo(radius, 0);
      pb.cubicTo(radius, -k * radius, cx, cy, tipHalf, -tail);
      pb.lineTo(-tipHalf, -tail);
      pb.cubicTo(-cx, cy, -radius, -k * radius, -radius, 0);
      arcToBuilder(pb, radius, radius, 180, 180);
      pb.close();
    } else if (s === '.callout.roundrect') {
      const r = Math.max(0, Math.min(N('cornerRadius', 25), hw, hh));
      pb.addRRect(this.ck.RRectXY(this.ck.LTRBRect(-hw, -hh, hw, hh), r, r));
      const tail = P('tail', -50, 150), tw = Math.max(0, N('tailWidth', 40));
      pb.moveTo(tail[0] - tw / 2, tail[1]);
      pb.lineTo(tail[0] + tw / 2, tail[1]);
      pb.lineTo(Math.max(-hw, Math.min(hw, tail[0])), Math.min(hh, Math.max(-hh, tail[1])));
      pb.close();
    } else if (s === '.arrow' || s === '.wideline') {
      const start = P('start', 0, 0), end = P('end', 250, -250);
      const lw = Math.abs(N('lineWidth', 40));
      const dx = end[0] - start[0], dy = end[1] - start[1];
      const len = Math.hypot(dx, dy) || 1;
      const ux = dx / len, uy = dy / len, nx = -uy, ny = ux;
      if (s === '.arrow') {
        const hwHead = Math.abs(N('headWidth', 120)) / 2, hl = Math.min(len, Math.abs(N('headLength', 130)));
        const bx = end[0] - ux * hl, by = end[1] - uy * hl;
        poly([
          [start[0] + nx * lw / 2, start[1] + ny * lw / 2], [bx + nx * lw / 2, by + ny * lw / 2],
          [bx + nx * hwHead, by + ny * hwHead], end, [bx - nx * hwHead, by - ny * hwHead],
          [bx - nx * lw / 2, by - ny * lw / 2], [start[0] - nx * lw / 2, start[1] - ny * lw / 2],
        ]);
      } else {
        poly([[start[0] + nx * lw / 2, start[1] + ny * lw / 2], [end[0] + nx * lw / 2, end[1] + ny * lw / 2],
          [end[0] - nx * lw / 2, end[1] - ny * lw / 2], [start[0] - nx * lw / 2, start[1] - ny * lw / 2]]);
      }
    } else if (s === '.heart') {
      pb.moveTo(0, hh * 0.75);
      pb.cubicTo(-hw * 1.2, 0, -hw * 0.6, -hh, 0, -hh * 0.35);
      pb.cubicTo(hw * 0.6, -hh, hw * 1.2, 0, 0, hh * 0.75);
      pb.close();
    } else {
      pb.addRect(this.ck.LTRBRect(-hw, -hh, hw, hh));
    }
    const path = pb.detach(); pb.delete();
    return { path, evenOdd: false, w, h };
  }

  private getModelAtlas(mesh: ModelMesh) {
    const cached = this.modelAtlases.get(mesh);
    if (cached) return cached;
    const slots = new Map<number, number>();
    const textured: number[] = [];
    mesh.materials.forEach((m, i) => { if (m.textureImage) { slots.set(i, textured.length + 1); textured.push(i); } else slots.set(i, 0); });
    const count = textured.length + 1;
    const cols = Math.max(1, Math.ceil(Math.sqrt(count))), rows = Math.ceil(count / cols);
    const cell = 256;
    const cv = document.createElement('canvas'); cv.width = cols * cell; cv.height = rows * cell;
    const cx = cv.getContext('2d');
    if (!cx) return null;
    cx.fillStyle = '#ffffff'; cx.fillRect(0, 0, cv.width, cv.height);
    textured.forEach((mi, idx) => {
      const slot = idx + 1, sx = (slot % cols) * cell, sy = Math.floor(slot / cols) * cell;
      const img = mesh.materials[mi].textureImage!;
      try { cx.drawImage(img, sx, sy, cell, cell); } catch { }
    });
    const image = this.ck.MakeImageFromCanvasImageSource(cv);
    const shader = image.makeShaderOptions(this.ck.TileMode.Clamp, this.ck.TileMode.Clamp, this.ck.FilterMode.Linear, this.ck.MipmapMode.None);
    const entry = { image, shader, cols, cell, slots };
    this.modelAtlases.set(mesh, entry);
    return entry;
  }

  private drawModel(layer: Layer, u: number, timeMs: number, M: Mat): boolean {
    const mesh = this.media.getModel ? (this.media.getModel(layer.modelSrc) as ModelMesh | undefined) : undefined;
    if (!mesh || !mesh.triangles.length) return false;
    const c = this.canvasCk;
    const pMat = this.projResolver ? this.projResolver(layer, timeMs) : new DOMMatrix([M[0], M[1], M[2], M[3], M[4], M[5]]);
    const size = Math.max(1, Math.abs(evalAnim(layer.props.size, 0, u, 200)));
    const spin = evalAnim(layer.props.spin, 0, u, 0) * Math.max(0, (timeMs - layer.start) / 1000);
    const internal = new DOMMatrix().rotateAxisAngleSelf(0, 1, 0, spin).scaleSelf(size, size, size);
    const proj = pMat.multiply(internal);
    const lm4 = this.localMat4(layer, u, timeMs);
    const map4 = (m: DOMMatrix, x: number, y: number, z: number, w: number): [number, number, number, number] => [
      m.m11 * x + m.m21 * y + m.m31 * z + m.m41 * w,
      m.m12 * x + m.m22 * y + m.m32 * z + m.m42 * w,
      m.m13 * x + m.m23 * y + m.m33 * z + m.m43 * w,
      m.m14 * x + m.m24 * y + m.m34 * z + m.m44 * w,
    ];
    const count = mesh.positions.length / 3;
    const sx = new Float64Array(count), sy = new Float64Array(count), sw = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      const o = i * 3;
      const [px, py, , pw] = map4(proj, mesh.positions[o], mesh.positions[o + 1], mesh.positions[o + 2], 1);
      const w = Math.abs(pw) < 1e-6 ? 1e-6 : pw;
      sx[i] = px / w; sy[i] = py / w; sw[i] = w;
    }
    interface LightItem { kind: number; pos: [number, number, number]; dir: [number, number, number]; col: [number, number, number]; intensity: number; falloff: number }
    const lights: LightItem[] = [];
    const norm3 = (x: number, y: number, z: number): [number, number, number] => { const l = Math.hypot(x, y, z) || 1; return [x / l, y / l, z / l]; };
    const lightLayers = (this.textContext?.layers ?? this.scene.layers).filter((l) => l.tag === 'light' && !l.hidden && this.activeAtAnyTag(l, timeMs)).slice(0, 4);
    for (const ll of lightLayers) {
      const kind = ll.lightType === 'ambient' ? 0 : ll.lightType === 'point' ? 2 : 1;
      const pos: [number, number, number] = [0, 1, 2].map((i) => evalAnim(ll.transform.location, i, this.localU(ll, timeMs), 0)) as [number, number, number];
      const dv = map4(lm4OrSelf(ll, this), 0, 0, -1, 0);
      const dir = norm3(dv[0], dv[1], dv[2]);
      const ca = ll.props.color ? evalAnim(ll.props.color, 1, this.localU(ll, timeMs), 1) : 1;
      const cg = ll.props.color ? evalAnim(ll.props.color, 2, this.localU(ll, timeMs), 1) : 1;
      const cb = ll.props.color ? evalAnim(ll.props.color, 3, this.localU(ll, timeMs), 1) : 1;
      lights.push({ kind, pos, dir, col: [ca, cg, cb], intensity: Math.max(0, Math.min(4, evalAnim(ll.props.intensity, 0, this.localU(ll, timeMs), 1))), falloff: Math.max(0, evalAnim(ll.props.falloff, 0, this.localU(ll, timeMs), 0)) });
    }
    const lightAngle = deg(evalAnim(layer.props.lightAngle, 0, u, 135));
    const defLight = norm3(Math.cos(lightAngle), -Math.sin(lightAngle), -1.2);
    const ambient = Math.max(0, evalAnim(layer.props.ambient, 0, u, 0.35));
    const intensity = Math.max(0, evalAnim(layer.props.intensity, 0, u, 1));

    const triCount = mesh.triangles.length / 3;
    const order = Array.from({ length: triCount }, (_v, i) => i);
    const depthOf = (t: number) => {
      const k = t * 3;
      return (sw[mesh.triangles[k]] + sw[mesh.triangles[k + 1]] + sw[mesh.triangles[k + 2]]) / 3;
    };
    order.sort((a, b) => depthOf(b) - depthOf(a));
    const maxFaces = 18000;
    const stride = Math.max(1, Math.ceil(order.length / maxFaces));
    const atlas = this.getModelAtlas(mesh);
    const posArr: number[] = [], uvArr: number[] = [], colArr: number[] = [];
    const pushUv = (mi: number, ui: number) => {
      if (!atlas) { uvArr.push(0, 0); return; }
      const slot = atlas.slots.get(mi) ?? 0;
      if (slot === 0) { uvArr.push(2, 2); return; }
      const u0 = mesh.uvs[ui * 2] || 0, v0 = mesh.uvs[ui * 2 + 1] || 0;
      const uw = u0 < 0 || u0 > 1 ? u0 - Math.floor(u0) : u0, vw = v0 < 0 || v0 > 1 ? v0 - Math.floor(v0) : v0;
      const uc = Math.max(0.003, Math.min(0.997, uw)), vc = Math.max(0.003, Math.min(0.997, vw));
      const cx = (slot % atlas.cols) * atlas.cell, cy = Math.floor(slot / atlas.cols) * atlas.cell;
      uvArr.push(cx + uc * atlas.cell, cy + vc * atlas.cell);
    };
    for (let oi = 0; oi < order.length; oi += stride) {
      const t = order[oi], k = t * 3;
      const ia = mesh.triangles[k], ib = mesh.triangles[k + 1], ic = mesh.triangles[k + 2];
      if (sw[ia] < 20 || sw[ib] < 20 || sw[ic] < 20) continue;
      if (![sx[ia], sy[ia], sx[ib], sy[ib], sx[ic], sy[ic]].every(Number.isFinite)) continue;
      const va = mesh.positions, ix = va[ib * 3] - va[ia * 3], iy = va[ib * 3 + 1] - va[ia * 3 + 1], iz = va[ib * 3 + 2] - va[ia * 3 + 2];
      const jx = va[ic * 3] - va[ia * 3], jy = va[ic * 3 + 1] - va[ia * 3 + 1], jz = va[ic * 3 + 2] - va[ia * 3 + 2];
      let nx = iy * jz - iz * jy, ny = iz * jx - ix * jz, nz = ix * jy - iy * jx;
      const n0 = map4(internal, nx, ny, nz, 0);
      const n1 = map4(lm4, n0[0], n0[1], n0[2], 0);
      [nx, ny, nz] = norm3(n1[0], n1[1], n1[2]);
      const m0 = map4(internal, (va[ia * 3] + va[ib * 3] + va[ic * 3]) / 3, (va[ia * 3 + 1] + va[ib * 3 + 1] + va[ic * 3 + 1]) / 3, (va[ia * 3 + 2] + va[ib * 3 + 2] + va[ic * 3 + 2]) / 3, 1);
      const wp = map4(lm4, m0[0], m0[1], m0[2], 1);
      let lr = ambient, lg = ambient, lb = ambient;
      if (!lights.length) {
        const d = Math.max(0, nx * defLight[0] + ny * defLight[1] + nz * defLight[2]) * intensity;
        lr += d; lg += d; lb += d;
      } else {
        for (const li of lights) {
          let amount = li.intensity;
          if (li.kind !== 0) {
            let dir = li.dir;
            if (li.kind === 2) {
              dir = norm3(li.pos[0] - wp[0], li.pos[1] - wp[1], li.pos[2] - wp[2]);
              const distance = Math.hypot(li.pos[0] - wp[0], li.pos[1] - wp[1], li.pos[2] - wp[2]) / 1000;
              amount /= 1 + li.falloff * distance * distance;
            }
            amount *= Math.max(0, nx * dir[0] + ny * dir[1] + nz * dir[2]);
          }
          lr += amount * li.col[0]; lg += amount * li.col[1]; lb += amount * li.col[2];
        }
      }
      const mi = mesh.triMat[t] ?? 0;
      const mat = mesh.materials[mi] || { color: [1, 1, 1, 1] };
      const mc = mat.textureImage ? mat.color : mat.color;
      const litScale = mat.textureImage ? Math.min(1.6, (Math.min(2.5, lr) + Math.min(2.5, lg) + Math.min(2.5, lb)) / 3) : 1;
      let r = mc[0] * (mat.textureImage ? litScale : Math.min(2.5, lr)), g = mc[1] * (mat.textureImage ? litScale : Math.min(2.5, lg)), b = mc[2] * (mat.textureImage ? litScale : Math.min(2.5, lb)), a = mc[3];
      const look = layer.modelMaterials.find((m) => m.index === mi);
      if (look?.tint) {
        const tc = argbHexColor(look.tint, [1, 1, 1, 1]);
        r *= tc[0]; g *= tc[1]; b *= tc[2]; a *= tc[3];
      }
      r = Math.min(1, Math.max(0, r)); g = Math.min(1, Math.max(0, g)); b = Math.min(1, Math.max(0, b)); a = Math.min(1, Math.max(0, a));
      for (const vi of [ia, ib, ic]) {
        posArr.push(sx[vi], sy[vi]);
        pushUv(mi, vi);
        colArr.push(r, g, b, a);
      }
    }
    if (!posArr.length) return false;
    try {
      const verts = this.ck.MakeVertices(this.ck.VertexMode.Triangles, posArr, uvArr, new Float32Array(colArr), null, true);
      const p = new this.ck.Paint();
      p.setAntiAlias(false);
      if (atlas) p.setShader(atlas.shader);
      c.drawVertices(verts, this.ck.BlendMode.Modulate, p);
      p.delete(); verts.delete();
      return true;
    } catch { return false; }
  }

  private gradientShader(spec: GradientSpec, w: number, h: number): any | null {
    const boxX = -w / 2, boxY = -h / 2;
    const p0: [number, number] = [boxX + spec.start[0] * w, boxY + spec.start[1] * h];
    const p1: [number, number] = [boxX + spec.end[0] * w, boxY + spec.end[1] * h];
    const c0 = argbHexColor(spec.startColor, [1, 1, 1, 1]);
    const c1 = argbHexColor(spec.endColor, [1, 1, 1, 1]);
    const colors = [this.ck.Color4f(c0[0], c0[1], c0[2], c0[3]), this.ck.Color4f(c1[0], c1[1], c1[2], c1[3])];
    try {
      if (spec.type === 'radial') {
        const r = Math.max(1e-3, Math.hypot(p1[0] - p0[0], p1[1] - p0[1]));
        return this.ck.Shader.MakeRadialGradient(p0, r, colors, null, this.ck.TileMode.Clamp);
      }
      if (spec.type === 'sweep') {
        const startAngle = Math.atan2(p0[1] - boxY, p0[0] - boxX) * 180 / Math.PI;
        return this.ck.Shader.MakeSweepGradient(p0[0], p0[1], colors, [0, 1], this.ck.TileMode.Clamp, null, undefined, startAngle, startAngle + 360);
      }
      return this.ck.Shader.MakeLinearGradient(p0, p1, colors, [0, 1], this.ck.TileMode.Clamp);
    } catch { return null; }
  }

  private borderStrokePaint(e: EdgeSpec, u: number): any {
    const col = animColor(e.color, u, [1, 1, 1, 1]);
    const op = Math.max(0, Math.min(1, evalAnim(e.opacity, 0, u, 1)));
    const centered = e.direction === 'centered';
    const size = Math.max(0, evalAnim(e.size, 0, u, centered ? 4 : 6));
    const p = this.paint([col[0], col[1], col[2], col[3] * op]);
    p.setStyle(this.ck.PaintStyle.Stroke);
    p.setStrokeWidth(size);
    p.setStrokeJoin(this.ck.StrokeJoin.Round);
    p.setStrokeCap(this.ck.StrokeCap.Round);
    return p;
  }

  private drawShapeBorders(layer: Layer, u: number, path: any, outside: boolean) {
    for (const e of layer.borders) {
      if (!e.enabled || !layer.borders.length) continue;
      const isOut = e.direction === 'outside';
      if (isOut !== outside) continue;
      const p = this.borderStrokePaint(e, u);
      if (e.direction === 'inside') {
        const c = this.canvasCk;
        c.save(); c.clipPath(path, this.ck.ClipOp.Intersect, true);
        p.setStrokeWidth(Math.max(0.01, p.getStrokeWidth() * 2));
        c.drawPath(path, p);
        c.restore();
      } else if (isOut) {
        p.setStrokeWidth(Math.max(0.01, p.getStrokeWidth() * 2));
        this.canvasCk.drawPath(path, p);
      } else {
        this.canvasCk.drawPath(path, p);
      }
      p.delete();
    }
  }

  private freehandGeometry(s: FreehandStrokeSpec, pts: { x: number; y: number; p: number }[]): any | null {
    if (!pts.length) return null;
    const pb = new this.ck.PathBuilder();
    const sizeAt = (p: number) => s.minSize + (1 - s.minSize) * Math.pow(Math.min(1, p), s.curve);
    const radii = pts.map((pt) => Math.max(0.01, (s.tool === 'brush' ? sizeAt(pt.p) : 1) * s.width / 2));
    if (s.tool === 'fill' || (s.tool === 'eraser' && s.fillArea && pts.length > 2)) {
      pb.addPolygon(pts.flatMap((pt) => [pt.x, pt.y]), true);
      const out = pb.detach(); pb.delete(); return out;
    }
    if (s.tool === 'brush' || pts.length === 1) {
      for (let i = 0; i < pts.length; i++) pb.addCircle(pts[i].x, pts[i].y, radii[i], true);
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i], c = pts[i + 1], r0 = radii[i], r1 = radii[i + 1];
        const dx = c.x - a.x, dy = c.y - a.y, d = Math.hypot(dx, dy);
        if (d <= Math.abs(r0 - r1) + 1e-4) continue;
        const ux = dx / d, uy = dy / d, nx = -uy, ny = ux;
        const k = (r0 - r1) / d, h = Math.sqrt(Math.max(0, 1 - k * k));
        const m1x = k * ux + h * nx, m1y = k * uy + h * ny, m2x = k * ux - h * nx, m2y = k * uy - h * ny;
        let q = [a.x + r0 * m1x, a.y + r0 * m1y, c.x + r1 * m1x, c.y + r1 * m1y, c.x + r1 * m2x, c.y + r1 * m2y, a.x + r0 * m2x, a.y + r0 * m2y];
        let area = 0;
        for (let j = 0; j < 4; j++) area += q[j * 2] * q[((j + 1) % 4) * 2 + 1] - q[((j + 1) % 4) * 2] * q[j * 2 + 1];
        if (area < 0) q = [q[0], q[1], q[6], q[7], q[4], q[5], q[2], q[3]];
        pb.addPolygon(q, true);
      }
      const out = pb.detach(); pb.delete(); return out;
    }
    pb.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) pb.lineTo(pts[i].x, pts[i].y);
    const out = pb.detach(); pb.delete(); return out;
  }

  private drawFreehandList(list: FreehandStrokeSpec[], u: number, layer: Layer, overrideColor?: RGBA): boolean {
    if (!list.length) return false;
    const c = this.canvasCk;
    const hasEraser = list.some((x) => x.tool === 'eraser');
    const lp = hasEraser ? this.paint([1, 1, 1, 1]) : null;
    const saved = hasEraser ? c.saveLayer(lp) : 0;
    if (lp) lp.delete();
    const totalLen = list.reduce((acc, s) => {
      let l = 0;
      for (let i = 1; i < s.points.length; i++) l += Math.hypot(s.points[i].x - s.points[i - 1].x, s.points[i].y - s.points[i - 1].y);
      return acc + Math.max(l, 1);
    }, 0);
    let progressStart = 0, progressEnd = 1;
    for (const e of layer.effects) {
      if (e.hidden) continue;
      const id = effShort(e.id);
      if (id === 'drawing.progress' || id === 'drawingprogress') {
        progressStart = Math.max(0, Math.min(1, evalAnim(e.props.start, 0, u, 0)));
        progressEnd = Math.max(progressStart, Math.min(1, evalAnim(e.props.end, 0, u, 1)));
      }
    }
    const rStart = progressStart * totalLen, rEnd = progressEnd * totalLen;
    let offset = 0, drew = false;
    for (const s of list) {
      let length = 0;
      const cum: number[] = [0];
      for (let i = 1; i < s.points.length; i++) { length += Math.hypot(s.points[i].x - s.points[i - 1].x, s.points[i].y - s.points[i - 1].y); cum.push(length); }
      const segLen = Math.max(1, length);
      const lo = Math.max(rStart - offset, 0), hi = Math.min(rEnd - offset, segLen);
      offset += segLen;
      if (hi <= lo || !s.points.length) continue;
      const sampleAt = (d: number) => {
        const t = Math.max(0, Math.min(1, d / Math.max(1e-6, length)));
        const target = t * length;
        for (let i = 0; i + 1 < cum.length; i++) {
          if (target <= cum[i + 1] || i + 2 === cum.length) {
            const span = Math.max(1e-6, cum[i + 1] - cum[i]);
            const f = Math.max(0, Math.min(1, (target - cum[i]) / span));
            const a = s.points[i], b = s.points[i + 1] || a;
            return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, p: a.p + (b.p - a.p) * f };
          }
        }
        return s.points[0];
      };
      const sub: { x: number; y: number; p: number }[] = [sampleAt(lo)];
      for (let i = 1; i < s.points.length - 1; i++) if (cum[i] > lo && cum[i] < hi) sub.push(s.points[i]);
      if (hi > lo) sub.push(sampleAt(hi));
      const geom = this.freehandGeometry(s, sub.length ? sub : [s.points[0]]);
      if (!geom) continue;
      const col = overrideColor ?? s.color;
      const alpha = Math.max(0, Math.min(1, col[3] * s.flow));
      const p = this.paint([col[0], col[1], col[2], alpha]);
      if (s.tool === 'eraser') p.setBlendMode(this.ck.BlendMode.Clear);
      if (s.tool === 'pen' && sub.length > 1) {
        p.setStyle(this.ck.PaintStyle.Stroke);
        p.setStrokeWidth(s.width);
        p.setStrokeCap(this.ck.StrokeCap.Round);
        p.setStrokeJoin(this.ck.StrokeJoin.Round);
      }
      c.drawPath(geom, p);
      p.delete(); geom.delete();
      drew = true;
    }
    if (hasEraser) c.restoreToCount(saved);
    return drew;
  }

  private drawShape(layer: Layer, u: number, timeMs: number, playing: boolean): boolean {
    if (layer.tag === 'drawing' && layer.drawingStrokes.length) {
      let col: RGBA | undefined;
      for (const e of layer.effects) if (!e.hidden && effShort(e.id) === 'strokecolor') col = animColor(e.props.color, u, [1, 0.18, 0.12, 0.96]);
      const d = this.drawFreehandList(layer.drawingStrokes, u, layer, col);
      if (d) return true;
    }
    const c = this.canvasCk;
    const geom = this.shapeGeometry(layer, u);
    const { path, w, h } = geom;
    if (w <= 0 || h <= 0) { path.delete(); return false; }
    if (geom.evenOdd) path.setFillType(this.ck.FillType.EvenOdd);
    const x = -w / 2, y = -h / 2;
    const mediaUri = layer.fillImage || layer.fillVideo;
    let drew = false;
    this.drawShapeBorders(layer, u, path, true);
    if (layer.fillType === 'media' || mediaUri) {
      const res = this.media.get(mediaUri);
      c.save();
      c.clipPath(path, this.ck.ClipOp.Intersect, true);
      if (res && res.kind === 'image' && res.image) {
        const img = this.keyedImage(res, layer, u);
        if (img) {
          const p = this.paint();
          const block = this.pixelBlock(layer, u, w, h);
          if (block && block > 1) {
            const pw = Math.max(1, Math.min(512, Math.floor(w / block))), ph = Math.max(1, Math.min(512, Math.floor(h / block)));
            const tmp = this.pixelCanvas || (this.pixelCanvas = document.createElement('canvas'));
            if (tmp.width !== pw || tmp.height !== ph) { tmp.width = pw; tmp.height = ph; }
            const tctx = tmp.getContext('2d');
            if (tctx && res.image) {
              tctx.clearRect(0, 0, pw, ph);
              drawCover2D(tctx, res.image, res.width, res.height, 0, 0, pw, ph, layer.mediaFillMode, layer.mediaCrop);
              const tmpImg = this.ck.MakeImageFromCanvasImageSource(tmp);
              this.drawImageCover(tmpImg, pw, ph, x, y, w, h, 'stretch', null, p, true);
              tmpImg.delete();
            }
          } else {
            this.drawImageCover(img, res.width, res.height, x, y, w, h, layer.mediaFillMode, layer.mediaCrop, p);
          }
          p.delete();
        }
      } else if (res && res.kind === 'video' && res.video) {
        const img = this.ckImage(res, timeMs, layer);
        if (img) {
          const p = this.paint();
          this.drawImageCover(img, res.video.videoWidth || res.width || 1280, res.video.videoHeight || res.height || 720, x, y, w, h, layer.mediaFillMode, layer.mediaCrop, p);
          p.delete();
        }
      } else {
        this.drawPlaceholder(x, y, w, h, mediaUri ? mediaFilename(mediaUri) : layer.label);
      }
      c.restore();
      drew = true;
    } else if (layer.fillType !== 'none') {
      const col = animColor(layer.fillColor, u, [1, 1, 1, 1]);
      const p = this.paint(col);
      let sh: any = null;
      if (layer.gradient) { sh = this.gradientShader(layer.gradient, w, h); if (sh) p.setShader(sh); }
      c.drawPath(path, p);
      if (sh) sh.delete();
      p.delete();
      drew = true;
    }
    this.drawShapeBorders(layer, u, path, false);
    if (layer.stroke && layer.stroke.enabled) {
      let size = Math.abs(evalAnim(layer.stroke.size, 0, u, 4));
      let col = animColor(layer.stroke.color, u, [1, 1, 1, 1]);
      for (const e of layer.effects) {
        if (e.hidden) continue;
        const id = effShort(e.id);
        if (id === 'strokecolor' || id === 'drawing.strokecolor') {
          const c = animColor(e.props.color, u, [1, 1, 1, 1]);
          col = c;
        } else if (id === 'stroketaper' || id === 'drawing.stroketaper') {
          const s0 = Math.max(0, Math.min(1, evalAnim(e.props.start, 0, u, 0)));
          const s1 = Math.max(0, Math.min(1, evalAnim(e.props.end, 0, u, 1)));
          const avg = Math.max(0.05, (s0 + s1) / 2 || 0.5);
          size *= avg;
        }
      }
      if (size > 0.001) {
        const p = this.paint(col);
        p.setStyle(this.ck.PaintStyle.Stroke);
        p.setStrokeWidth(size);
        p.setStrokeCap(layer.stroke.cap === 'butt' || layer.stroke.cap === 'square' ? this.ck.StrokeCap[layer.stroke.cap === 'butt' ? 'Butt' : 'Square'] : this.ck.StrokeCap.Round);
        p.setStrokeJoin(layer.stroke.join === 'miter' || layer.stroke.join === 'round' ? this.ck.StrokeJoin[layer.stroke.join === 'miter' ? 'Miter' : 'Round'] : this.ck.StrokeJoin.Bevel);
        c.drawPath(path, p);
        p.delete();
        drew = true;
      }
    }
    path.delete();
    return drew;
  }

  private drawPlaceholder(x: number, y: number, w: number, h: number, label: string) {
    const c = this.canvasCk;
    const p = this.paint([1, 1, 1, 0.08]);
    c.drawRect(this.ck.XYWHRect(x, y, w, h), p);
    p.delete();
    const sp = this.paint([1, 1, 1, 0.35]);
    sp.setStyle(this.ck.PaintStyle.Stroke);
    sp.setStrokeWidth(Math.max(1, Math.min(w, h) * 0.008));
    c.drawRect(this.ck.XYWHRect(x, y, w, h), sp);
    sp.delete();
  }

  private fontFor(layer: Layer, weightOverride?: number): { font: any; key: string } {
    const txt = layer.text!;
    const w = weightOverride ?? txt.weight;
    const spec = w === txt.weight ? txt : { ...txt, weight: w };
    const face = typefaceFor(this.env, spec);
    const font = new this.ck.Font(face, txt.size);
    font.setSubpixel(true);
    if (txt.italic) font.setSkewX(-0.2);
    if (w > txt.weight + 120) font.setEmbolden(true);
    return { font, key: `${txt.family}:${txt.source}:${txt.size.toFixed(2)}:${w}:${txt.italic}` };
  }

  private charWidth(font: any, fontKey: string, ch: string): number {
    let cache = this.widthCache.get(fontKey);
    if (!cache) { cache = new Map(); this.widthCache.set(fontKey, cache); }
    const hit = cache.get(ch);
    if (hit !== undefined) return hit;
    let w = 0;
    try {
      const ids = font.getGlyphIDs(ch);
      if (ids && ids.length) { const widths = font.getGlyphWidths(ids); w = Number(widths[0]) || 0; }
    } catch { w = 0; }
    cache.set(ch, w);
    return w;
  }

  private measureLine(font: any, fontKey: string, text: string, letterSpacing: number): number {
    let w = 0;
    for (const ch of text) w += this.charWidth(font, fontKey, ch) + letterSpacing;
    return Math.max(0, w - (text.length ? letterSpacing : 0));
  }

  private colliderPolygonsForLayer(layer: Layer, u: number): P2Local[] {
    const polys: P2Local[] = [];
    for (const e of layer.effects) {
      if (e.hidden || effShort(e.id) !== 'collider2d') continue;
      const shape = Math.round(evalAnim(e.props.shape, 0, u, 0));
      const w = Math.max(1, evalAnim(e.props.width, 0, u, 200));
      const h = Math.max(1, evalAnim(e.props.height, 0, u, 200));
      if (shape === 1) polys.push([[0, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]]);
      else if (shape === 2) {
        const pts: P2Local = [];
        for (let i = 0; i < 32; i++) { const a = i * Math.PI * 2 / 32; pts.push([Math.cos(a) * w / 2, Math.sin(a) * h / 2]); }
        polys.push(pts);
      } else polys.push([[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]]);
    }
    if (polys.length) return polys;
    if (layer.tag === 'nullobj' || layer.tag === 'audio' || layer.tag === 'camera' || layer.tag === 'light') return polys;
    const [w, h] = this.layerSize(layer, u);
    if (layer.shape === '.circle') {
      const pts: P2Local = [];
      for (let i = 0; i < 32; i++) { const a = i * Math.PI * 2 / 32; pts.push([Math.cos(a) * w / 2, Math.sin(a) * h / 2]); }
      return [pts];
    }
    return [[[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]]];
  }

  private applyTextPhysics(layer: Layer, e: Effect, u: number, timeMs: number, glyphs: { x: number; y: number; adv: number; charIndex: number }[], font: any, metrics: any, gTrans: Mat[], gAlpha: number[]) {
    const val = (n: string, f: number) => effectParamScalar(e, n, 0, u, f);
    const startOffset = Math.max(0, val('startTime', 0.3));
    const startMs = layer.start + startOffset * 1000;
    if (timeMs <= startMs) return;
    const ctx = this.textContext;
    const layers = ctx && ctx.layers[ctx.index] === layer ? ctx.layers : [layer];
    const worldAt = ctx && ctx.layers[ctx.index] === layer ? ctx.worldAt : (l: Layer, ms: number): Mat => {
      const loc = [0, 1, 2].map((i) => evalAnim(l.transform.location, i, this.localU(l, ms), 0));
      return [1, 0, 0, 1, loc[0], loc[1]];
    };
    const boxMap = new Map<number, GlyphBodySpec>();
    for (const g of glyphs) {
      if (boxMap.has(g.charIndex)) continue;
      const top = g.y + (metrics?.ascent ?? -txtSizeFallback(layer) * 0.8);
      const bottom = g.y + (metrics?.descent ?? layer.text!.size * 0.2);
      boxMap.set(g.charIndex, { index: g.charIndex, left: g.x, top, right: g.x + Math.max(1, g.adv), bottom });
    }
    const sortedEntries = [...boxMap.entries()].sort((a, b) => a[0] - b[0]);
    const boxes: GlyphBodySpec[] = sortedEntries.map(([ci, b]) => ({ ...b, index: ci }));

    const mode = Math.round(val('colliderMode', 2));
    const solidUntil = val('solidUntilImpact', 1) >= 0.5;
    const gravity = Math.max(0, Math.min(50, val('gravity', 9.8)));
    const gravityAngle = val('gravityAngle', 90);
    const floorY = val('floorY', 0.85) * this.scene.height;
    const shatterForce = Math.max(0, Math.min(30, val('shatterForce', 2.5)));
    const bounce = Math.max(0, Math.min(1, val('bounce', 0.45)));
    const spin = Math.max(0, Math.min(5, val('spin', 1)));
    const friction = Math.max(0, Math.min(4, val('friction', 0.5)));
    const fadeAfter = val('fadeAfterImpact', 0) >= 0.5;
    const fadeDelay = Math.max(0, val('fadeDelay', 0.3)), fadeDur = Math.max(0.05, val('fadeDuration', 0.6));
    const seed = Math.round(val('seed', 1));

    let primary: ColliderShape[] = [];
    let colliderKind: 'floor' | 'screen' | 'body' = 'floor';
    let primaryId: string | null = null;
    if (mode === 2) colliderKind = 'screen';
    else if (mode === 1) {
      const rawId = e.props.colliderLayer && e.props.colliderLayer.value.length ? e.props.colliderLayer.value[0] : 0;
      const target = layers.find((l) => l.id === String(Math.round(rawId))) || layers.find((l) => l.id === String(rawId));
      if (target && !target.hidden && target.id !== layer.id) {
        primaryId = target.id;
        colliderKind = 'body';
        const polys = this.colliderPolygonsForLayer(target, this.localU(target, timeMs));
        primary = polys.map((local) => ({ local, poseAt: (ms: number) => worldAt(target, ms) }));
      } else colliderKind = 'floor';
    } else colliderKind = 'floor';

    const extra: ColliderShape[] = [];
    for (const l of layers) {
      if (l.id === layer.id || (primaryId && l.id === primaryId) || l.hidden) continue;
      const hasCollider = l.effects.some((ce) => !ce.hidden && effShort(ce.id) === 'collider2d');
      if (!hasCollider || l.end < startMs || l.start > layer.end) continue;
      const polys = this.colliderPolygonsForLayer(l, this.localU(l, Math.max(l.start, Math.min(timeMs, l.end))));
      for (const local of polys) {
        extra.push({ local, poseAt: (ms: number) => worldAt(l, ms), startMs: l.start, endMs: l.end });
      }
    }

    const startM = worldAt(layer, startMs) as Affine;
    const nowM = worldAt(layer, timeMs) as Affine;
    const params: TextPhysicsParams = {
      startMs, gravity, gravityAngleDeg: gravityAngle, floorY, solidUntilImpact: solidUntil,
      shatterForce, bounce, spin, friction, fadeAfterImpact: fadeAfter,
      fadeDelaySec: fadeDelay, fadeDurationSec: fadeDur, seed,
      colliderKind, screenW: this.scene.width, screenH: this.scene.height,
    };
    const r2 = (n: number) => Math.round(n * 100) / 100;
    const sigParts: unknown[] = [
      startMs, startM.map(r2), gravity, gravityAngle, r2(floorY), solidUntil, shatterForce, bounce, spin, friction,
      fadeAfter, fadeDelay, fadeDur, seed, colliderKind, primaryId,
      sortedEntries.map(([, b]) => [r2(b.left), r2(b.top), r2(b.right), r2(b.bottom)]),
      primary.map((p) => p.local.map(([x, y]) => [r2(x), r2(y)])),
      extra.map((p) => p.local.map(([x, y]) => [r2(x), r2(y)])),
    ];
    const key = `${layer.id}:${e.id}:${JSON.stringify(sigParts)}`;
    let entry = this.physicsSims.get(key);
    if (!entry) {
      const sim = new TextPhysicsSim(boxes, startM, params, primary, extra);
      entry = { sim, boxes };
      if (this.physicsSims.size > 64) {
        const oldest = this.physicsSims.keys().next().value;
        if (oldest) this.physicsSims.delete(oldest);
      }
      this.physicsSims.set(key, entry);
    }
    const samples = entry.sim.sample(timeMs, nowM);
    if (!samples) return;
    for (let gi = 0; gi < glyphs.length; gi++) {
      const g = glyphs[gi];
      const s = samples.get(g.charIndex);
      if (!s || (Math.abs(s.dx) < 1e-4 && Math.abs(s.dy) < 1e-4 && Math.abs(s.rot) < 1e-4)) { if (s) gAlpha[gi] *= s.alpha; continue; }
      const cx = g.x + g.adv / 2, cy = g.y - layer.text!.size * 0.35;
      const a = deg(s.rot), cs = Math.cos(a), sn = Math.sin(a);
      const m: Mat = [cs, sn, -sn, cs, cx + s.dx - (cs * cx - sn * cy), cy + s.dy - (sn * cx + cs * cy)];
      gTrans[gi] = mul(m, gTrans[gi]);
      gAlpha[gi] *= s.alpha;
    }
  }

  private textGuideBelowPath(layer: Layer, timeMs: number): any | null {
    const ctx = this.textContext;
    if (!ctx || ctx.layers[ctx.index] !== layer || ctx.timeMs !== timeMs) return null;
    const layers = ctx.layers;
    let prev: Layer | undefined;
    if (layer.pathLayer) {
      prev = layers.find((l) => l.id === layer.pathLayer && l.id !== layer.id);
    }
    if (!prev) {
      for (let i = ctx.index - 1; i >= 0; i--) {
        if (layers[i].id !== layer.id) { prev = layers[i]; break; }
      }
    }
    if (!prev || prev.hidden || prev.tag === 'nullobj' || prev.tag === 'camera' || prev.tag === 'audio' || prev.tag === 'light') return null;
    try {
      const geom2 = this.shapeGeometry(prev, this.localU(prev, timeMs));
      const prevWorld = ctx.worldAt(prev, timeMs);
      const invM = this.inverseMat(ctx.worldAt(layer, timeMs));
      if (!invM) { geom2.path.delete(); return null; }
      const m = mul(invM, prevWorld);
      const pb = new this.ck.PathBuilder();
      pb.addPath(geom2.path, [m[0], m[2], m[4], m[1], m[3], m[5]]);
      const out = pb.detach();
      pb.delete();
      geom2.path.delete();
      return out;
    } catch { return null; }
  }

  private inverseMat(m: Mat): Mat | null {
    const det = m[0] * m[3] - m[1] * m[2];
    if (Math.abs(det) < 1e-12 || !Number.isFinite(det)) return null;
    const inv = 1 / det;
    return [m[3] * inv, -m[1] * inv, -m[2] * inv, m[0] * inv, (m[2] * m[5] - m[3] * m[4]) * inv, (m[1] * m[4] - m[0] * m[5]) * inv];
  }

  private drawText(layer: Layer, u: number, timeMs: number): boolean {
    const txt = layer.text;
    if (!txt || !txt.content) return false;
    const c = this.canvasCk;
    let letterSpacing = txt.letterSpacing * txt.size, lineSpacing = txt.lineSpacing;
    let content = txt.content;
    for (const e of layer.effects) {
      if (e.hidden) continue;
      const id = effName(e.id);
      const val = (n: string, f: number) => effectParamScalar(e, n, 0, u, f);
      if (id === 'textspacing') {
        letterSpacing = val('letterspacing', txt.letterSpacing) * txt.size;
        lineSpacing = val('linespacing', lineSpacing);
      } else if (id === 'textprogress') {
        const rawStyle = e.props.style ? val('style', 0) : (e.id.startsWith('com.alightcreative') ? 1 : 0);
        if (rawStyle >= 0.5) content = cursorSliceText(content, val('start', 0), val('end', 1));
      } else if (id === 'counter' || id === 'countupdown') {
        const add = evalAnim(e.props.offset ?? e.props.add, 0, u, 0);
        const mul = evalAnim(e.props.scale ?? e.props.multiply, 0, u, 1);
        content = content.replace(/-?\d+(?:\.\d+)?/g, (m) => {
          const v = Number(m) * mul + add;
          const dec = (m.split('.')[1] || '').length;
          return Number.isFinite(v) ? v.toFixed(dec) : m;
        });
      } else if (id === 'timecode') {
        const sec = Math.max(0, (timeMs - layer.start) / 1000);
        const fps = this.scene.fps || 30;
        const frames = Math.floor((sec % 1) * fps);
        const total = Math.floor(sec);
        const hh = String(Math.floor(total / 3600)).padStart(2, '0');
        const mm = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
        const ss = String(total % 60).padStart(2, '0');
        const fmt = Math.round(val('format', 6));
        content = fmt === 2 || fmt === 4 ? `${String(Math.floor(sec * 1000)).padStart(5, '0')}` : `${hh}:${mm}:${ss}:${String(frames).padStart(2, '0')}`;
      } else if (id === 'textrand' || id === 'textrandomizer') {
        const amount = Math.max(0, Math.min(1, val('amount', 0.5)));
        const seed = Math.round(val('seed', 0) * 1000);
        const rev = Math.round(val('evolution', 0) * 24);
        const startF = val('start', 0), endF = val('end', 1);
        const cs = Math.round(val('charset', 1));
        const sets = ['ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz', '0123456789', 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789', '!@#$%^&*()-_=+[]{};:,.<>?/'];
        const charset = sets[Math.max(0, Math.min(sets.length - 1, cs - 1))] ?? sets[0];
        const keep = val('keepSpaces', 1) >= 0.5;
        const chars = [...content];
        const total = Math.max(1, chars.length);
        content = chars.map((ch, i) => {
          const p = i / total;
          if (p < startF || p > endF) return ch;
          if (/\s/.test(ch) && keep) return ch;
          const u1 = unit64(mix64(seed + i * 31) ^ rev, i);
          if (u1 > amount) return ch;
          const u2 = unit64(mix64(seed + i * 17 + 7) ^ rev, i + 1);
          return charset[Math.floor(u2 * charset.length) % charset.length];
        }).join('');
      }
    }
    const fwEffect = layer.effects.find((e) => !e.hidden && effName(e.id) === 'fontweight');
    const effectiveWeight = fwEffect ? Math.max(1, Math.min(1000, evalAnim(fwEffect.props.weight, 0, u, txt.weight))) : txt.weight;
    const { font, key: fontKey } = this.fontFor(layer, effectiveWeight);
    let metrics: any = { ascent: -txt.size * 0.8, descent: txt.size * 0.2 };
    try { metrics = font.getMetrics(); } catch { }
    const wrapWidth = txt.wrapWidth || 0;
    interface Glyph { ch: string; x: number; y: number; adv: number; line: number; char: number; word: number; charIndex: number; gid?: number; gFont?: any; }
    const glyphs: Glyph[] = [];
    const shapedFonts: any[] = [];
    let shapedOk = false;
    let lineCount = 0, lineH = Math.max(1, (metrics.descent - metrics.ascent)) * Math.max(0.5, lineSpacing || 1);
    try {
      const prov = getParagraphProvider();
      if (prov && this.ck.ParagraphBuilder && this.ck.ParagraphStyle) {
        const variations: { axis: string; value: number }[] = [{ axis: 'wght', value: effectiveWeight }];
        for (const m of (txt.variation || '').matchAll(/([A-Za-z]{4})\s*([0-9.+-]+)/g)) variations.push({ axis: m[1], value: Number(m[2]) });
        const pstyle = new this.ck.ParagraphStyle({
          textStyle: {
            color: this.ck.BLACK, fontSize: txt.size,
            fontFamilies: [fontAliasForText(txt, effectiveWeight), 'DejaVu Sans', 'DejaVu Serif', 'DejaVu Sans Mono'],
            letterSpacing, fontVariations: variations,
            ...(effectiveWeight !== txt.weight ? { fontStyle: { weight: Math.round(effectiveWeight), width: 5, slant: txt.italic ? 1 : 0 } } : {}),
            ...(txt.locale ? { locale: txt.locale } : {}),
          },
          textAlign: txt.align === 'justify' ? this.ck.TextAlign.Justify : this.ck.TextAlign.Left,
        });
        const pb = this.ck.ParagraphBuilder.MakeFromFontProvider(pstyle, prov);
        pb.addText(content);
        const para = pb.build();
        const paraWidth = wrapWidth ? wrapWidth + letterSpacing : Math.max(2048, txt.size * content.length) + letterSpacing;
        para.layout(Math.max(32, paraWidth));
        const sl = para.getShapedLines();
        lineCount = Math.max(1, sl.length);
        const baseStep = sl.length > 1 ? Math.max(1, sl[1].baseline - sl[0].baseline) : lineH;
        lineH = baseStep * Math.max(0.5, lineSpacing || 1);
        const totalHShaped = lineCount * lineH;
        const byteToU16 = utf8ByteToUtf16(content);
        const charAtOff = new Int32Array(content.length + 2), wordAtOff = new Int32Array(content.length + 2);
        let ord = 0, wOrd = -1, inW = false;
        for (let pos = 0; pos < content.length;) {
          const cp = content.codePointAt(pos)!;
          const len = cp > 0xFFFF ? 2 : 1;
          const chStr = content.slice(pos, pos + len);
          const ws = /\s/.test(chStr) || chStr === '\n';
          if (chStr !== '\n') {
            if (ws) inW = false; else if (!inW) { wOrd++; inW = true; }
          }
          for (let k = 0; k < len; k++) { charAtOff[pos + k] = ord; wordAtOff[pos + k] = wOrd; }
          pos += len;
          if (chStr !== '\n') ord++;
        }
        charAtOff[content.length] = ord; wordAtOff[content.length] = wOrd;
        const runFonts = new Map<any, any>();
        for (let li = 0; li < sl.length; li++) {
          const items: { gid: number; px: number; py: number; adv: number; off: number; run: any }[] = [];
          for (const run of sl[li].runs) {
            const gids = run.glyphs, posArr = run.positions, offs = run.offsets;
            for (let k = 0; k < gids.length; k++) {
              const byteOff = Math.min(byteToU16.length - 1, Math.max(0, offs ? offs[k] : 0));
              const off = byteToU16[byteOff] ?? 0;
              const chNow = content[off] ?? '';
              if (/\s/.test(chNow)) continue;
              const px = posArr[2 * k], nextPx = posArr[2 * (k + 1)] ?? px;
              const adv = Math.abs(nextPx - px) || txt.size * 0.5;
              items.push({ gid: gids[k], px, py: posArr[2 * k + 1], adv, off, run });
            }
          }
          if (!items.length) continue;
          let minX = Infinity, maxX = -Infinity;
          for (const it of items) { minX = Math.min(minX, it.px); maxX = Math.max(maxX, it.px + it.adv); }
          const shiftX = txt.align === 'left' && wrapWidth ? -wrapWidth / 2 - minX : txt.align === 'right' && wrapWidth ? wrapWidth / 2 - maxX : -(minX + maxX) / 2;
          const lineShift = li * lineH - metrics.ascent;
          for (const it of items) {
            let gf = runFonts.get(it.run);
            if (!gf) {
              try { gf = new this.ck.Font(it.run.typeface || typefaceFor(this.env, txt), Number(it.run.size) || txt.size); if (txt.italic && it.run.typeface) gf.setSkewX(-0.2); } catch { gf = font; }
              runFonts.set(it.run, gf);
              shapedFonts.push(gf);
            }
            const gx = it.px + shiftX, gy = -totalHShaped / 2 + lineShift;
            const ci = charAtOff[it.off] ?? glyphs.length;
            glyphs.push({ ch: content[it.off] || '', x: gx, y: gy, adv: it.adv, line: li, char: ci, word: wordAtOff[it.off] ?? 0, charIndex: ci, gid: it.gid, gFont: gf });
          }
        }
        try { if (typeof pstyle.delete === 'function') pstyle.delete(); } catch { }
        para.delete(); pb.delete();
        shapedOk = glyphs.length > 0;
      }
    } catch { shapedOk = false; }

    const lines: string[] = [];
    if (!shapedOk) {
      for (const para of content.split(/\r?\n/)) {
        if (!wrapWidth || this.measureLine(font, fontKey, para, letterSpacing) <= wrapWidth) { lines.push(para); continue; }
        const words = para.split(/\s+/);
        let line = '';
        for (const word of words) {
          const test = line ? line + ' ' + word : word;
          if (line && this.measureLine(font, fontKey, test, letterSpacing) > wrapWidth) { lines.push(line); line = word; }
          else line = test;
        }
        lines.push(line);
      }
      lineH = Math.max(1, (metrics.descent - metrics.ascent)) * Math.max(0.5, lineSpacing || 1);
      const totalH = lines.length * lineH;
      lineCount = lines.length;
      let charIndex = 0, wordIndex = -1, inWord = false;
      for (let li = 0; li < lines.length; li++) {
        const line = lines[li];
        const lineWidth = this.measureLine(font, fontKey, line, letterSpacing);
        const lineX = txt.align === 'left' ? -wrapWidth / 2 : txt.align === 'right' ? wrapWidth / 2 - lineWidth : -lineWidth / 2;
        const baselineY = -totalH / 2 + li * lineH - metrics.ascent;
        let cx = lineX;
        for (const ch of line) {
          const adv = this.charWidth(font, fontKey, ch) + letterSpacing;
          const isSpace = /\s/.test(ch);
          if (!isSpace) {
            if (!inWord) { wordIndex++; inWord = true; }
            glyphs.push({ ch, x: cx, y: baselineY, adv, line: li, char: charIndex, word: wordIndex, charIndex });
          } else inWord = false;
          cx += adv;
          charIndex++;
        }
      }
    }
    const drawOneGlyph = (gg: Glyph, p: any) => {
      if (gg.gid !== undefined && gg.gFont) {
        this.scratchGlyph[0] = gg.gid;
        c.drawGlyphs(this.scratchGlyph, ZERO_POS, gg.x, gg.y, gg.gFont, p);
      } else c.drawText(gg.ch, gg.x, gg.y, p, font);
    };
    const cleanupFonts = () => { for (const f of shapedFonts) { if (f !== font) { try { f.delete(); } catch { } } } font.delete(); };
    let revealFrac = 1;
    const gTrans: Mat[] = glyphs.map(() => IDENT);
    const gAlpha: number[] = glyphs.map(() => 1);
    const seconds = Math.max(0, (timeMs - layer.start) / 1000);
    for (const e of layer.effects) {
      if (e.hidden) continue;
      const id = effName(e.id);
      const val = (n: string, f: number) => effectParamScalar(e, n, 0, u, f);
      if (id === 'textprogress' || id === 'textprogress2') {
        const p = Math.max(0, val('end', val('progress', 1)));
        const start = Math.max(0, Math.min(1, val('start', 0)));
        const style = e.props.style ? val('style', 0) : (e.id.startsWith('com.alightcreative') ? 1 : 0);
        if (style < 0.5) {
          const unitChoice = Math.round(val('unit', 0)), dir = Math.round(val('direction', 0));
          const unitOfG = (g: Glyph) => unitChoice === 1 ? g.word : unitChoice === 2 ? g.line : g.charIndex;
          const ids = Array.from(new Set(glyphs.map(unitOfG))).sort((a, b) => a - b);
          const idMap = new Map(ids.map((uid, idx) => [uid, idx]));
          const cnt = Math.max(1, ids.length), softness = Math.max(0, val('softness', 0)), seed = val('seed', 1);
          const appearance = Math.round(val('appearance', 1)), distance = val('distance', 40);
          for (let gi = 0; gi < glyphs.length; gi++) {
            const idx = idMap.get(unitOfG(glyphs[gi])) ?? 0;
            let rank = idx;
            if (dir === 1) rank = cnt - 1 - idx;
            else if (dir === 2) rank = Math.round(Math.abs(idx - (cnt - 1) / 2) * 2);
            else if (dir === 3) rank = Math.floor(unit64(mix64(seed * 31 + idx), idx) * cnt);
            let v = Math.max(0, Math.min(1, (p - start - (rank / cnt) * (p - start)) / (softness / 10 + 0.25)));
            if (appearance === 0) v = v > 0.05 ? 1 : 0;
            const eased = 1 - Math.pow(1 - v, 3);
            let mx = 0, my = 0, sc = 1, alpha = v;
            switch (appearance) {
              case 0: alpha = v > 0.02 ? 1 : 0; break;
              case 2: my = distance * (1 - eased); break;
              case 3: my = -distance * (1 - eased); break;
              case 4: mx = distance * (1 - eased); break;
              case 5: mx = -distance * (1 - eased); break;
              case 6: { const b = v - 1; sc = 1 + 2.70158 * b * b * b + 1.70158 * b * b; alpha = Math.min(1, v * 4); break; }
              case 7: sc = 2 - eased; break;
              case 8: my = (1 - v) * distance * 0.5; alpha = v; break;
              default: break;
            }
            if (v <= 0.001) gAlpha[gi] = 0;
            else {
              const cx = glyphs[gi].x + glyphs[gi].adv / 2, cy = glyphs[gi].y - txt.size * 0.35;
              const m: Mat = [sc, 0, 0, sc, cx + mx - sc * cx, cy + my - sc * cy];
              gTrans[gi] = mul(m, gTrans[gi]);
              gAlpha[gi] *= Math.max(0, Math.min(1, alpha));
            }
          }
        }
      } else if (id === 'textblips') {
        if (evalAnim(e.props.reveal, 0, u, 1) < 0.5) continue;
        const speed = Math.max(0.1, evalAnim(e.props.speed, 0, u, 30));
        const pause = Math.max(0, evalAnim(e.props.pause, 0, u, 0.25));
        const delay = evalAnim(e.props.delay, 0, u, 0);
        const now = seconds - delay + 1e-4;
        const times: number[] = [];
        let clock = 0;
        for (let i = 0; i < content.length; i++) {
          times[i] = clock;
          const ch = content[i];
          if (/\s/.test(ch)) continue;
          clock += 1 / speed;
          if (/[.?!,;:]/.test(ch)) clock += pause;
        }
        for (let gi = 0; gi < glyphs.length; gi++) {
          const at = times[glyphs[gi].charIndex] ?? 0;
          if (at > now) gAlpha[gi] = 0;
        }
      } else if (id === 'textshake') {
        const val = (n: string, f: number) => effectParamScalar(e, n, 0, u, f);
        const style = Math.round(val('style', 1));
        const amount = val('amount', 4), speed = val('speed', 24), cycles = val('cycles', 1), spread = val('spread', 30);
        const turn = val('rotation', 0), tilt = val('tilt', 15), letters = val('letters', 1), every = val('every', 0.6);
        const seed = val('seed', 1), start = val('start', 0), end = val('end', 1);
        const unitMode = Math.round(val('unit', 0));
        const unitOf = (g: Glyph): number => unitMode === 2 ? g.line : unitMode === 1 ? g.word : g.char;
        const ids = Array.from(new Set(glyphs.map(unitOf))).sort((a, b) => a - b);
        const idToIdx = new Map(ids.map((uid, i) => [uid, i]));
        const count = Math.max(1, ids.length);
        const rangeW = (rank: number): number => {
          const w = Math.max(0, Math.min(1, (rank + 1) / count));
          if (w < start || w > end) return 0;
          return start === end ? 1 : Math.sin(Math.PI * (w - start) / (end - start));
        };
        const randStep = (idx: number, step: number, axis: number): number =>
          unit64(mix64(seed * 7919 + idx * 104729 + step * 31 + axis * 131), idx) * 2 - 1;
        const wiggle = (idx: number): { x: number; y: number; angle: number } => {
          if (!Number.isFinite(seconds)) return { x: 0, y: 0, angle: 0 };
          if (style <= 1) {
            const clock = seconds * Math.max(speed, 0);
            const step = Math.floor(clock);
            const f = style === 0 ? clock - step : 0;
            const sm = f * f * (3 - 2 * f);
            const at = (axis: number) => randStep(idx, step, axis) + (randStep(idx, step + 1, axis) - randStep(idx, step, axis)) * sm;
            return { x: amount * at(1), y: amount * at(2), angle: (style === 4 ? tilt : turn) * at(3) };
          }
          const phase = 2 * Math.PI * (((seconds * cycles) % 1 + 1) % 1) - idx * spread * Math.PI / 180;
          if (style === 2) return { x: 0, y: amount * Math.sin(phase), angle: 0 };
          if (style === 3) return { x: amount * Math.cos(phase), y: amount * Math.sin(phase), angle: 0 };
          return { x: 0, y: 0, angle: (style === 4 ? tilt : turn) * Math.sin(phase) };
        };
        for (let gi = 0; gi < glyphs.length; gi++) {
          const g = glyphs[gi];
          const idx = idToIdx.get(unitOf(g)) ?? 0;
          const picked = letters >= 1 ? true : letters <= 0 ? false : (() => {
            const roundN = every > 0 ? Math.floor(seconds / every) : 0;
            const h = unit64(mix64(seed * 9301 + idx * 49297 + roundN * 233), idx);
            return h < letters;
          })();
          if (!picked) continue;
          const w = rangeW(idx);
          if (w <= 0) continue;
          const wg = wiggle(idx);
          const cx = g.x + g.adv / 2, cy = g.y - txt.size * 0.35;
          const ang = deg(wg.angle * w);
          const cos = Math.cos(ang), sin = Math.sin(ang);
          const m: Mat = [cos, sin, -sin, cos, cx + wg.x * w - (cos * cx - sin * cy), cy + wg.y * w - (sin * cx + cos * cy)];
          gTrans[gi] = mul(gTrans[gi], m);
        }
      } else if (id === 'textpath') {
        const val = (n: string, f: number) => effectParamScalar(e, n, 0, u, f);
        const pt = (n: string, dx: number, dy: number): [number, number] => [
          e.props[n] ? evalAnim(e.props[n], 0, u, dx) : dx,
          e.props[n] ? evalAnim(e.props[n], 1, u, dy) : dy,
        ];
        const shape = Math.round(val('shape', 0));
        let svg = '';
        let guideFromLayer: any | null = null;
        if (shape === 2) {
          guideFromLayer = this.textGuideBelowPath(layer, timeMs);
        } else if (shape === 1) {
          const [cx, cy] = pt('center', 0, 0);
          const r = Math.max(1, Math.abs(val('radius', 220)));
          const k = 0.5522847498 * r;
          svg = `M ${cx} ${cy - r} C ${cx + k} ${cy - r} ${cx + r} ${cy - k} ${cx + r} ${cy} C ${cx + r} ${cy + k} ${cx + k} ${cy + r} ${cx} ${cy + r} C ${cx - k} ${cy + r} ${cx - r} ${cy + k} ${cx - r} ${cy} C ${cx - r} ${cy - k} ${cx - k} ${cy - r} ${cx} ${cy - r} Z`;
        } else {
          const [sx, sy] = pt('start', -300, 80);
          const [c1x, c1y] = pt('control1', -200, -120);
          const [c2x, c2y] = pt('control2', 200, -120);
          const [ex, ey] = pt('end', 300, 80);
          svg = `M ${sx} ${sy} C ${c1x} ${c1y} ${c2x} ${c2y} ${ex} ${ey}`;
        }
        const guide = guideFromLayer ?? (svg ? this.ck.Path.MakeFromSVGString(svg) : null);
        if (guide && glyphs.length) {
          const iter = new this.ck.ContourMeasureIter(guide, false, 1);
          const parts: { cm: any; len: number }[] = [];
          let length = 0;
          let cm = iter.next();
          while (cm) {
            const len = cm.length();
            if (len > 0) { parts.push({ cm, len }); length += len; }
            else { try { cm.delete(); } catch { } }
            cm = iter.next();
          }
          try { iter.delete(); } catch { }
          if (parts.length && length > 0) {
            let closed = shape === 1;
            closed = parts.length === 1 ? parts[0].cm.isClosed() : closed;
            const reverse = val('reverse', 0) >= 0.5;
            const turn = val('rotate', 1) >= 0.5;
            const align = Math.round(val('align', 1));
            const position = val('position', 0.5) * length;
            const shift = val('baseline', 0);
            const place = (d: number): [number, number, number, number] | null => {
              let rem = d;
              for (let i = 0; i < parts.length; i++) {
                const part = parts[i];
                if (rem <= part.len || i + 1 === parts.length) {
                  const res = part.cm.getPosTan(Math.max(0, Math.min(part.len, rem)));
                  return [res[0], res[1], res[2], res[3]];
                }
                rem -= part.len;
              }
              return null;
            };
            const lineMap = new Map<number, { left: number; right: number; base: number }>();
            for (const g of glyphs) {
              const ext = lineMap.get(g.line) ?? { left: Infinity, right: -Infinity, base: g.y };
              ext.left = Math.min(ext.left, g.x);
              ext.right = Math.max(ext.right, g.x + g.adv);
              lineMap.set(g.line, ext);
            }
            const firstLine = lineMap.size ? lineMap.get(Math.min(...lineMap.keys()))! : { left: 0, right: 0, base: 0 };
            const first = firstLine.base + shift;
            for (let gi = 0; gi < glyphs.length; gi++) {
              const g = glyphs[gi];
              const ext = lineMap.get(g.line) ?? firstLine;
              const anchor = align <= 0 ? ext.left : align >= 2 ? ext.right : (ext.left + ext.right) / 2;
              const mid = g.x + g.adv / 2;
              let along = position + mid - anchor;
              if (closed) along = ((along % length) + length) % length;
              else if (reverse) along = length - along;
              const at = place(along);
              if (!at) continue;
              let [ax, ay, tx, ty] = at;
              if (reverse && !closed) { tx = -tx; ty = -ty; }
              if (!turn) { tx = 1; ty = 0; }
              const nx = -ty, ny = tx;
              const m: Mat = [tx, ty, nx, ny, ax - tx * mid - nx * first, ay - ty * mid - ny * first];
              gTrans[gi] = mul(m, gTrans[gi]);
            }
          }
          for (const p of parts) { try { p.cm.delete(); } catch { } }
          guide.delete();
        }
      } else if (id === 'textphysics') {
        this.applyTextPhysics(layer, e, u, timeMs, glyphs, font, metrics, gTrans, gAlpha);
      }
    }
    const totalGlyphs = Math.max(1, glyphs.length);
    const fill = animColor(layer.fillColor, u, [1, 1, 1, 1]);
    const tt = layer.effects.find((e) => !e.hidden && effName(e.id) === 'texttransform');
    if (!tt) {
      for (let gi = 0; gi < glyphs.length; gi++) {
        if ((gi + 1) / totalGlyphs > revealFrac + 1e-6) break;
        if (gAlpha[gi] <= 0.002) continue;
        const p = this.paint([fill[0], fill[1], fill[2], fill[3] * gAlpha[gi]]);
        const isIdent = gTrans[gi][0] === 1 && gTrans[gi][1] === 0 && gTrans[gi][2] === 0 && gTrans[gi][3] === 1 && gTrans[gi][4] === 0 && gTrans[gi][5] === 0;
        if (!isIdent) { c.save(); c.concat(dom(gTrans[gi])); drawOneGlyph(glyphs[gi], p); c.restore(); }
        else drawOneGlyph(glyphs[gi], p);
        p.delete();
      }
      this.drawTextBorders(layer, u, glyphs, font, gTrans, gAlpha);
      cleanupFonts();
      return true;
    }
    const val = (n: string, f: number) => evalAnim(tt.props[n], 0, u, f);
    const start = val('start', 0), end = val('end', 1), phase = val('phase', 0);
    const component = Math.round(val('component', 1));
    const anchor = Math.round(val('anchor', 0));
    const offX = evalAnim(tt.props.offset, 0, u, 0), offY = evalAnim(tt.props.offset, 1, u, -5);
    const angle = val('angle', 0), scaleBy = val('scale', 0.06);
    const stretch = val('stretch', 0), alphaParam = Math.max(-1, Math.min(0, val('alpha', 0)));
    const useFill = val('useFillColor', 0) >= 0.5;
    const easeIn = Math.max(-1, Math.min(1, val('easeIn', 0))), easeOut = Math.max(-1, Math.min(1, val('easeOut', 0)));
    const overlap = Math.max(0, val('overlap', 0)), smoothness = Math.max(0, Math.min(1, val('smoothness', 0)));
    const randomOrder = val('randomOrder', 0) >= 0.5;
    const seed = val('seed', 1);
    const shapeParam = Math.max(0, Math.min(2, Math.round(val('shape', 1))));
    const shape = [0, 5, 3, 1, 2, 4][shapeParam];
    const tint = animRGBA(tt.props.fillColor, u, [1, 0, 1, 0]);
    const unitOf = (g: Glyph): number => {
      if (component === 2) return g.word;
      if (component === 3) return g.line;
      if (component === 0) return g.char;
      return g.charIndex;
    };
    const ids = Array.from(new Set(glyphs.map(unitOf))).sort((a, b) => a - b);
    const count = ids.length;
    const idToIdx = new Map(ids.map((id, i) => [id, i]));
    let ranks = ids.map((_id, i) => i);
    if (randomOrder) {
      const perm = shuffledRanks(count, seed);
      ranks = new Array(count);
      for (let k = 0; k < count; k++) ranks[perm[k]] = k;
    }
    const span = 1 + overlap, total = count + 1 + 2 * overlap;
    const from = total * (start - phase), to = total * (end - phase) - span;
    const weightOf = (rank: number): number => {
      let w = 0;
      const a = Math.max(0, Math.min(1, (to - rank) / span)), b = Math.max(0, Math.min(1, (rank + span - from) / span));
      if (shape === 0) w = Math.min(a, b);
      else {
        const middle = (from + to) / 2 - span, half = (to - from + span) / 2;
        const d = half > 1e-6 ? (rank - middle) / half : (rank === middle ? 0 : 2);
        if (shape === 3) w = Math.max(0, 1 - Math.abs(d));
        else if (shape === 5) w = Math.exp(-4.9348022 * d * d);
        else if (shape === 4) w = Math.abs(d) < 1 ? Math.sqrt(1 - d * d) : 0;
        else w = Math.max(0, Math.min(1, shape === 1 ? (d + 1) / 2 : (1 - d) / 2));
      }
      w += (w * w * (3 - 2 * w) - w) * smoothness;
      if (easeIn < 0 || easeOut < 0) {
        const ww = Math.pow(w, 1 + 0.8 * easeIn);
        return 1 - Math.pow(1 - Math.max(0, Math.min(1, ww)), 1 + 0.8 * easeOut);
      }
      return w;
    };
    const baseCol = layer.fillColor && (layer.fillColor.value.length || layer.fillColor.keys.length) ? animColor(layer.fillColor, u, [1, 1, 1, 1]) : [1, 1, 1, 1] as RGBA;
    for (let gi = 0; gi < glyphs.length; gi++) {
      const g = glyphs[gi];
      if ((gi + 1) / totalGlyphs > revealFrac + 1e-6) continue;
      const unit = unitOf(g);
      const idx = idToIdx.get(unit) ?? 0;
      const rank = ranks[idx] ?? 0;
      const w = weightOf(rank);
      const gcx = anchor === 0 ? 0 : g.x + g.adv / 2;
      const gcy = anchor === 0 ? 0 : g.y - txt.size * 0.35;
      const moveX = offX * w, moveY = offY * w;
      const sc = 1 + scaleBy * w;
      const vs = Math.max(0, 1 + stretch * w);
      const rot = deg(angle * w);
      const a = Math.max(0, Math.min(1, 1 + alphaParam * w)) * gAlpha[gi];
      if (a <= 0.002) continue;
      let col: RGBA = fill;
      if (useFill && tint[0] > 0.001) {
        const mixA = Math.max(0, Math.min(1, tint[0] * w));
        col = [baseCol[0] * (1 - mixA) + tint[1] * mixA, baseCol[1] * (1 - mixA) + tint[2] * mixA, baseCol[2] * (1 - mixA) + tint[3] * mixA, baseCol[3] * a];
      } else col = [fill[0], fill[1], fill[2], fill[3] * a];
      const p = this.paint(col);
      const cos = Math.cos(rot), sin = Math.sin(rot);
      const m: Mat = [
        cos * sc, sin * sc, -sin * sc * vs, cos * sc * vs,
        gcx + moveX - (cos * sc * gcx - sin * sc * vs * gcy),
        gcy * vs + moveY - (sin * sc * gcx + cos * sc * vs * gcy),
      ];
      const totalM = mul(gTrans[gi], m);
      c.save(); c.concat(dom(totalM));
      drawOneGlyph(g, p);
      c.restore();
      p.delete();
    }
    this.drawTextBorders(layer, u, glyphs, font, gTrans, gAlpha);
    cleanupFonts();
    return true;
  }

  private drawTextBorders(layer: Layer, u: number, glyphs: { ch: string; x: number; y: number; charIndex: number; gid?: number; gFont?: any }[], font: any, gTrans: Mat[], gAlpha: number[]) {
    if (!layer.borders.length) return;
    for (const e of layer.borders) {
      if (!e.enabled) continue;
      const p = this.borderStrokePaint(e, u);
      for (let gi = 0; gi < glyphs.length; gi++) {
        if (gAlpha[gi] <= 0.01) continue;
        const g = glyphs[gi];
        const c = this.canvasCk;
        c.save(); c.concat(dom(gTrans[gi]));
        if (g.gid !== undefined && g.gFont) { this.scratchGlyph[0] = g.gid; c.drawGlyphs(this.scratchGlyph, ZERO_POS, g.x, g.y, g.gFont, p); } else c.drawText(g.ch, g.x, g.y, p, font);
        c.restore();
      }
      p.delete();
    }
  }

  private drawGradientOverlay(layer: Layer, u: number) {
    for (const g of layer.effects) {
      if (g.hidden) continue;
      const id = effName(g.id);
      if (id !== 'gradientoverlay2' && id !== 'gradientoverlay') continue;
      const c = this.canvasCk;
      const geom = this.shapeGeometry(layer, u);
      const { w, h } = geom;
      if (w <= 0 || h <= 0) { geom.path.delete(); return; }
      const c1 = animColor(g.props.color1, u, [1, 1, 1, 1]);
      const c2 = animColor(g.props.color2, u, [0, 0, 0, 1]);
      const alpha = Math.max(0, Math.min(1, effectParamScalar(g, 'alpha', 0, u, effectParamScalar(g, 'opacity', 0, u, 1))));
      if (alpha <= 0.001) { geom.path.delete(); return; }
      const angle = deg(evalAnim(g.props.angle, 0, u, 0));
      const len = Math.hypot(w, h) / 2;
      const cx = Math.cos(angle) * len, cy = Math.sin(angle) * len;
      const shader = this.ck.Shader.MakeLinearGradient(
        [0, 0], [cx * 2, cy * 2],
        [this.ck.Color4f(c1[0], c1[1], c1[2], c1[3] * alpha), this.ck.Color4f(c2[0], c2[1], c2[2], c2[3] * alpha)],
        null, this.ck.TileMode.Clamp,
      );
      const p = this.paint();
      p.setShader(shader);
      if (layer.tag === 'text') {
        const [tw, th] = this.layerSize(layer, u);
        c.drawRect(this.ck.XYWHRect(-tw / 2, -th / 2, tw, th), p);
      } else {
        c.drawPath(geom.path, p);
      }
      p.delete(); shader.delete(); geom.path.delete();
      return;
    }
  }

  private drawOverlays(layer: Layer, u: number) {
    const c = this.canvasCk;
    for (const e of layer.effects) {
      if (e.hidden || effName(e.id) !== 'vignette') continue;
      const val = (n: string, f: number) => effectParamScalar(e, n, 0, u, f);
      const strength = Math.max(0, val('strength', 0.5));
      if (strength <= 0.001) continue;
      const [w, h] = this.layerSize(layer, u);
      const r = Math.hypot(w, h) / 2;
      const col = this.fxColor(e, u, ['color', 'overlaycolor'], [0, 0, 0, 1]);
      const shader = this.ck.Shader.MakeRadialGradient(
        [0, 0], r,
        [this.ck.Color4f(col[0], col[1], col[2], 0), this.ck.Color4f(col[0], col[1], col[2], Math.min(1, strength * col[3]))],
        [0, 1], this.ck.TileMode.Clamp,
      );
      const p = this.paint();
      p.setShader(shader);
      c.drawRect(this.ck.XYWHRect(-w / 2 - 2, -h / 2 - 2, w + 4, h + 4), p);
      p.delete(); shader.delete();
    }
  }
}

function parseColorDef(v: any): number[] {
  if (Array.isArray(v) && v.length >= 4) return [v[1] / 255, v[2] / 255, v[3] / 255, v[0] / 255];
  if (typeof v === 'string' && v.startsWith('#')) {
    const h = v.slice(1);
    if (h.length === 8) { const n = parseInt(h, 16); return [((n >>> 16) & 255) / 255, ((n >>> 8) & 255) / 255, (n & 255) / 255, ((n >>> 24) & 255) / 255]; }
    if (h.length === 6) { const n = parseInt(h, 16); return [((n >>> 16) & 255) / 255, ((n >>> 8) & 255) / 255, (n & 255) / 255, 1]; }
  }
  return [1, 1, 1, 1];
}

function mix64(x: number): number {
  return Number(mixBig(BigInt(Math.trunc(x) >>> 0)) & 0xffffffffffffn);
}

function unit64(key: number, channel: number): number {
  const k = BigInt(Math.trunc(key));
  let x = k ^ mixBig(BigInt(channel) * 0x9e3779b97f4a7c15n + 0x632be59bd9b4e019n);
  x = mixBig(x);
  return Number((x >> 11n) & 0x1fffffffffffffn) / 9007199254740992;
}

function mixBig(x: bigint): bigint {
  let v = (x + 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn;
  v = ((v ^ (v >> 30n)) * 0xbf58476d1ce4e5b9n) & 0xffffffffffffffffn;
  v = ((v ^ (v >> 27n)) * 0x94d049bb133111ebn) & 0xffffffffffffffffn;
  return (v ^ (v >> 31n)) & 0xffffffffffffffffn;
}

function arcToBuilder(pb: any, rx: number, ry: number, from: number, sweep: number) {
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / 90));
  const step = sweep / n;
  const k = 4 / 3 * Math.tan(deg(step) / 4);
  for (let i = 0; i < n; i++) {
    const d0 = from + step * i, d1 = d0 + step;
    const a0 = deg(d0), a1 = deg(d1);
    const p0x = rx * Math.cos(a0), p0y = -ry * Math.sin(a0);
    const p3x = rx * Math.cos(a1), p3y = -ry * Math.sin(a1);
    pb.cubicTo(
      p0x - k * rx * Math.sin(a0), p0y - k * ry * Math.cos(a0),
      p3x + k * rx * Math.sin(a1), p3y + k * ry * Math.cos(a1),
      p3x, p3y,
    );
  }
}

function shuffledRanks(count: number, seed: number): number[] {
  const MASK = (1n << 48n) - 1n;
  const MULT = 0x5DEECE66Dn;
  const start = 15234322 + seed * 35432882176;
  const key = Number.isFinite(start) ? BigInt(Math.trunc(Math.max(-9.2e18, Math.min(9.2e18, start)))) : 0n;
  let state = (key ^ MULT) & MASK;
  const next = () => { state = (state * MULT + 0xBn) & MASK; return Number(state >> 17n); };
  const ranks = Array.from({ length: Math.max(0, count) }, (_v, i) => i);
  for (let i = count; i > 1; i--) {
    let j = 0;
    if ((i & -i) === i) j = Math.floor((i * next()) / 2147483648);
    else { let bits = 0; do { bits = next(); j = bits % i; } while (bits - j + (i - 1) > 2147483647); }
    if (j < i) { const tmp = ranks[i - 1]; ranks[i - 1] = ranks[j]; ranks[j] = tmp; }
  }
  return ranks;
}

function clipPoly(poly: [number, number][], dx: number, dy: number, limit: number, keepAbove: boolean): [number, number][] {
  const out: [number, number][] = [];
  const inside = (p: [number, number]) => (keepAbove ? p[0] * dx + p[1] * dy >= limit : p[0] * dx + p[1] * dy <= limit);
  for (let i = 0; i < poly.length; i++) {
    const cur = poly[i], prev = poly[(i + poly.length - 1) % poly.length];
    const ci = inside(cur), pi = inside(prev);
    if (ci !== pi) {
      const c1 = prev[0] * dx + prev[1] * dy, c2 = cur[0] * dx + cur[1] * dy;
      const t = (limit - c1) / (c2 - c1);
      out.push([prev[0] + (cur[0] - prev[0]) * t, prev[1] + (cur[1] - prev[1]) * t]);
    }
    if (ci) out.push(cur);
  }
  return out;
}

function drawCover2D(ctx: CanvasRenderingContext2D, img: CanvasImageSource, iw: number, ih: number, x: number, y: number, w: number, h: number, mode: string, crop: [number, number, number, number] | null) {
  if (!iw || !ih) return;
  let sx = 0, sy = 0, sw = iw, sh = ih;
  if (crop) {
    sx = Math.max(0, crop[0]) * iw; sy = Math.max(0, crop[1]) * ih;
    sw = Math.max(1, (Math.min(1, crop[2]) - Math.max(0, crop[0]))) * iw;
    sh = Math.max(1, (Math.min(1, crop[3]) - Math.max(0, crop[1]))) * ih;
  }
  if (mode === 'stretch') { ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h); return; }
  const fit = mode === 'fit' || mode === 'contain';
  const scale = fit ? Math.min(w / sw, h / sh) : Math.max(w / sw, h / sh);
  const dw = sw * scale, dh = sh * scale;
  ctx.drawImage(img, sx, sy, sw, sh, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

export function mediaFilename(uri: string): string {
  const cut = Math.max(uri.lastIndexOf('/'), uri.lastIndexOf('\\'));
  const base = cut >= 0 ? uri.slice(cut + 1) : uri;
  return base.replace(/^amproj:/, '');
}
