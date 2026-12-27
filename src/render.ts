import { evalAnim, type Anim, type Layer, type Scene, type Effect, type OutlineSpec } from './amxml';
import { applyMotion, type MotionDelta } from './motion';
import { wave, unit } from './easing';

export interface MediaResource {
  uri: string;
  kind: 'image' | 'video' | 'audio' | 'unknown';
  filename: string;
  image?: ImageBitmap | HTMLImageElement;
  video?: HTMLVideoElement;
  width: number;
  height: number;
  missing: boolean;
}

export interface MediaLookup {
  get(uri: string): MediaResource | undefined;
  getModel?: (uri: string) => unknown;
}

type Mat = [number, number, number, number, number, number];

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

function applyMatTo(ctx: CanvasRenderingContext2D, m: Mat) {
  ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
}

export function parseColor(c: number[] | null | undefined, alphaOverride?: number): string {
  const a = c && c.length >= 4 ? c[0] : 1;
  const r = c && c.length >= 4 ? c[1] : c && c.length >= 3 ? c[0] : 1;
  const g = c && c.length >= 4 ? c[2] : c && c.length >= 3 ? c[1] : 1;
  const b = c && c.length >= 4 ? c[3] : c && c.length >= 3 ? c[2] : 1;
  const aa = alphaOverride ?? a;
  return `rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)},${Math.max(0, Math.min(1, aa))})`;
}

function animRGBA(a: Anim | undefined, t: number, fallback: [number, number, number, number]): [number, number, number, number] {
  if (!a || (!a.value.length && !a.keys.length)) return fallback;
  return [0, 1, 2, 3].map((i) => evalAnim(a, i, t, fallback[i])) as [number, number, number, number];
}

function animColor(a: Anim | undefined, t: number, fallback: string): string {
  if (!a || (!a.value.length && !a.keys.length)) return fallback;
  const c = [0, 1, 2, 3].map((i) => evalAnim(a, i, t, i === 0 ? 1 : 255));
  if (c.some((v) => v > 1.001)) return `rgba(${Math.round(c[1])},${Math.round(c[2])},${Math.round(c[3])},${Math.max(0, Math.min(1, c[0] / 255))})`;
  return parseColor(c);
}

function deg(d: number): number { return (d * Math.PI) / 180; }

export function effName(id: string): string {
  return id.replace(/^(?:com\.alightcreative\.(?:effects\.)?|absent\.)/, '').toLowerCase();
}

const BLEND_MODES: Record<string, GlobalCompositeOperation> = {
  normal: 'source-over', src: 'source-over', srcatop: 'source-atop', srcin: 'source-in', srcout: 'source-out',
  dst: 'destination-over', dstover: 'destination-over', dstin: 'destination-in', dstout: 'destination-out', dsttatop: 'destination-atop', dsttatop2: 'destination-atop',
  srcover: 'source-over', plus: 'lighter', add: 'lighter', lineardodge: 'lighter', screen: 'screen',
  multiply: 'multiply', overlay: 'overlay', darken: 'darken', lighten: 'lighten', colorburn: 'color-burn',
  linearburn: 'multiply', colordodge: 'color-dodge', difference: 'difference', exclusion: 'exclusion',
  hardlight: 'hard-light', softlight: 'soft-light', hue: 'hue', saturation: 'saturation', color: 'color',
  luminosity: 'luminosity', lighten2: 'lighten', xor: 'xor',
};

function parseHexColor(s: string): number[] {
  if (!s.startsWith('#')) return [1, 0, 0, 0];
  const n = parseInt(s.slice(1), 16);
  return [((n >>> 24) & 255) / 255, ((n >>> 16) & 255) / 255, ((n >>> 8) & 255) / 255, (n & 255) / 255];
}

export class Renderer {
  private ctx: CanvasRenderingContext2D;
  private base: Mat = IDENT;
  private timeMs = 0;
  private motionCache = new Map<string, MotionDelta>();
  private keyedCache = new WeakMap<object, Map<string, HTMLCanvasElement>>();
  private pixelCanvas: HTMLCanvasElement | null = null;

  constructor(private canvas: HTMLCanvasElement, private scene: Scene, private media: MediaLookup) {
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Canvas 2D unavailable');
    this.ctx = ctx;
  }

  resize(cssWidth: number, cssHeight: number, dpr = Math.min(2, window.devicePixelRatio || 1)) {
    const bw = Math.max(1, Math.round(cssWidth * dpr));
    const bh = Math.max(1, Math.round(cssHeight * dpr));
    if (this.canvas.width !== bw || this.canvas.height !== bh) {
      this.canvas.width = bw;
      this.canvas.height = bh;
    }
    const sx = bw / this.scene.width;
    const sy = bh / this.scene.height;
    this.base = [sx, 0, 0, sy, 0, 0];
  }

  private localMat(layer: Layer, t: number, timeMs: number): Mat {
    const tr = layer.transform;
    const delta = this.motion(layer, timeMs);
    const loc0 = evalAnim(tr.location, 0, t, 0) + delta.x, loc1 = evalAnim(tr.location, 1, t, 0) + delta.y;
    const rot = deg(evalAnim(tr.rotation, 0, t, 0) + delta.rotation);
    let sx = evalAnim(tr.scale, 0, t, 1) * delta.scaleX * delta.stretchX, sy = evalAnim(tr.scale, 1, t, sx) * delta.scaleY * delta.stretchY;
    const flip = this.flipScale(layer, t);
    sx *= flip[0]; sy *= flip[1];
    const pvx = evalAnim(tr.pivot, 0, t, 0), pvy = evalAnim(tr.pivot, 1, t, 0);
    const skx = Math.tan(deg(evalAnim(tr.skew, 0, t, 0))) + delta.skewX;
    const sky = Math.tan(deg(evalAnim(tr.skew, 1, t, 0)));
    const cos = Math.cos(rot), sin = Math.sin(rot);
    // Same order as AbsentMotion LayerMatrix: T(location) * R * Skew * S * T(-pivot).
    let m: Mat = [1, 0, 0, 1, loc0, loc1];
    m = mul(m, [cos, sin, -sin, cos, 0, 0]);
    m = mul(m, [1, sky, skx, 1, 0, 0]);
    m = mul(m, [sx, 0, 0, sy, 0, 0]);
    m = mul(m, [1, 0, 0, 1, -pvx, -pvy]);
    return m;
  }

  private flipScale(layer: Layer, u: number): [number, number] {
    for (const e of layer.effects) {
      if (e.hidden) continue;
      const id = effName(e.id);
      if (!id.startsWith('flip')) continue;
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
      if (e.hidden) continue;
      const id = effName(e.id);
      if (id !== 'timequant') continue;
      const u0 = Math.max(0, Math.min(1, (timeMs - layer.start) / span));
      const fps = evalAnim(e.props.stepsPerSecond ?? e.props.fps, 0, u0, 5);
      if (!(fps > 0)) return timeMs;
      return layer.start + Math.floor((timeMs + 0.999 - layer.start) * fps / 1000) * 1000 / fps;
    }
    return timeMs;
  }

  private localU(layer: Layer, timeMs: number): number {
    const span = layer.end - layer.start;
    if (!(span > 0)) return 0;
    const t = this.steppedTime(layer, timeMs);
    return Math.max(0, Math.min(1, (t - layer.start) / span));
  }

  private isActive(layer: Layer, timeMs: number): boolean {
    if (layer.hidden) return false;
    if (layer.tag === 'nullobj' || layer.tag === 'audio' || layer.tag === 'camera' || layer.tag === 'light') return false;
    if (layer.blending === 'mask') return false;
    if (layer.end > layer.start) return timeMs >= layer.start && timeMs <= layer.end;
    return timeMs >= layer.start;
  }

  draw(timeMs: number, playing: boolean) {
    const { ctx, scene } = this;
    this.timeMs = timeMs;
    this.motionCache.clear();
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.filter = 'none';
    ctx.fillStyle = parseColor(parseHexColor(scene.bgcolor));
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.restore();
    this.drawLayers(scene.layers, timeMs, this.base, playing, 0, false);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  private drawLayers(layers: Layer[], timeMs: number, parentMat: Mat, playing: boolean, depth: number, shuttered: boolean) {
    if (depth > 8 || !layers.length) return;
    const byId = new Map<string, Layer>();
    for (const l of layers) byId.set(l.id, l);
    const cache = new Map<string, Mat>();
    const worldAt = (layer: Layer, ms: number, d = 0): Mat => {
      const key = `${ms.toFixed(3)}:${layer.id}`;
      const hit = cache.get(key);
      if (hit) return hit;
      let m = this.localMat(layer, this.localU(layer, ms), ms);
      if (layer.parent && d < 16) {
        const parent = byId.get(layer.parent);
        if (parent) m = mul(worldAt(parent, ms, d + 1), m);
      }
      cache.set(key, m);
      return m;
    };
    for (let i = 0; i < layers.length; i++) {
      const layer = layers[i];
      if (!this.isActive(layer, timeMs)) continue;
      this.drawLayer(layer, i, layers, byId, worldAt, timeMs, parentMat, playing, depth, shuttered, 1);
    }
  }

  private drawLayer(
    layer: Layer, index: number, layers: Layer[], byId: Map<string, Layer>,
    worldAt: (layer: Layer, ms: number, d?: number) => Mat,
    timeMs: number, parentMat: Mat, playing: boolean, depth: number, shuttered: boolean, alphaScale: number,
  ) {
    const { ctx } = this;
    const u = this.localU(layer, timeMs);
    const delta = this.motion(layer, timeMs);
    const opacity = Math.max(0, Math.min(1, evalAnim(layer.transform.opacity, 0, u, 1) * delta.opacity * alphaScale));
    if (opacity <= 0.001) return;

    if (!shuttered) {
      const mb = this.motionBlur(layer, u);
      if (mb && mb.tune > 0 && (mb.position || mb.scale || mb.rotation)) {
        const mat0 = mul(parentMat, worldAt(layer, timeMs - (1000 / this.scene.fps) * mb.tune / 2));
        const mat1 = mul(parentMat, worldAt(layer, timeMs + (1000 / this.scene.fps) * mb.tune / 2));
        const steady = Math.abs(mat0[0] - mat1[0]) + Math.abs(mat0[1] - mat1[1]) + Math.abs(mat0[2] - mat1[2]) + Math.abs(mat0[3] - mat1[3]) + Math.abs(mat0[4] - mat1[4]) + Math.abs(mat0[5] - mat1[5]) < 1e-3;
        if (!steady) {
          const n = mb.tune > 2 ? 8 : 6;
          const open = (1000 / Math.max(1, this.scene.fps)) * mb.tune;
          for (let k = 0; k < n; k++) {
            const when = timeMs + open / 2 - open * (1 - (k + 0.5) / n);
            this.drawLayer(layer, index, layers, byId, worldAt, when, parentMat, playing, depth, true, alphaScale / n);
          }
          return;
        }
      }
    }

    if (!shuttered) {
      const sb = this.blurEffect(layer, u);
      if (sb) {
        const n = 8;
        for (let k = 0; k < n; k++) {
          const t = n > 1 ? k / (n - 1) - 0.5 : 0;
          let cell: Mat = IDENT;
          if (sb.kind === 'spin') cell = [Math.cos(deg(sb.amount * t)), Math.sin(deg(sb.amount * t)), -Math.sin(deg(sb.amount * t)), Math.cos(deg(sb.amount * t)), 0, 0];
          else { const sc = 1 + sb.amount * t; cell = [sc, 0, 0, sc, 0, 0]; }
          const bm = mul(worldAt(layer, timeMs), cell);
          ctx.save();
          ctx.globalAlpha *= alphaScale / n;
          this.drawContent(layer, mul(parentMat, bm), parentMat, u, timeMs, playing, depth, delta, true);
          ctx.restore();
        }
        return;
      }
    }

    const layerMat = mul(parentMat, worldAt(layer, timeMs));
    ctx.save();

    for (let j = index + 1; j < layers.length; j++) {
      const m = layers[j];
      if (m.blending !== 'mask' || m.hidden || (m.tag !== 'shape' && m.tag !== 'drawing' && m.tag !== 'text')) continue;
      if (m.end > m.start && (timeMs < m.start || timeMs > m.end)) continue;
      const mu = this.localU(m, timeMs);
      const mm = mul(parentMat, worldAt(m, timeMs));
      const geom = this.shapeGeometry(m, mu);
      const mp = new Path2D();
      mp.addPath(geom.path, new DOMMatrix([mm[0], mm[1], mm[2], mm[3], mm[4], mm[5]]));
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clip(mp, geom.evenOdd ? 'evenodd' : 'nonzero');
    }

    applyMatTo(ctx, layerMat);
    ctx.globalAlpha *= opacity;
    const blend = BLEND_MODES[(layer.blending || '').toLowerCase().replace(/[^a-z]/g, '')];
    if (blend) ctx.globalCompositeOperation = blend;
    const filter = this.buildFilter(layer, u);
    if (filter) ctx.filter = filter;

    const wipe = this.wipe(layer, u);
    if (wipe) this.clipWipe(layer, u, wipe);
    this.clipDrawingProgress(layer, u);

    const tile = this.tileEffect(layer, u);
    const repeat = this.repeatEffect(layer, u);
    let drew = false;
    if (tile) {
      drew = this.drawTiled(layer, layerMat, parentMat, u, timeMs, playing, depth, tile, shuttered);
    } else if (repeat) {
      drew = this.drawRepeated(layer, layerMat, parentMat, u, timeMs, playing, depth, repeat, delta, shuttered);
    } else {
      drew = this.drawContent(layer, layerMat, parentMat, u, timeMs, playing, depth, delta, shuttered);
    }
    if (drew) this.drawOverlays(layer, u, timeMs);
    ctx.restore();
  }

  private drawContent(layer: Layer, layerMat: Mat, parentMat: Mat, u: number, timeMs: number, playing: boolean, depth: number, delta: MotionDelta, shuttered: boolean): boolean {
    const { ctx } = this;
    let drew = false;
    if (layer.tag === 'embedScene' && layer.innerScene) {
      drew = this.drawGroup(layer, layerMat, timeMs, playing, depth, shuttered);
    } else if (layer.tag === 'text') {
      applyMatTo(ctx, layerMat);
      drew = this.drawText(layer, u);
    } else if (layer.tag === 'shape' || layer.tag === 'drawing') {
      applyMatTo(ctx, layerMat);
      drew = this.drawShape(layer, u, timeMs, playing);
    }
    if (drew) this.drawGradientOverlay(layer, u);
    if (drew && !shuttered && delta.echoCount > 0) {
      drew = this.drawEcho(layer, parentMat, timeMs, delta, playing);
    }
    return drew;
  }

  private drawGroup(layer: Layer, layerMat: Mat, timeMs: number, playing: boolean, depth: number, shuttered: boolean): boolean {
    const inner = layer.innerScene;
    if (!inner || depth > 8) return false;
    const clamped = Math.max(layer.start, Math.min(timeMs, layer.end));
    const innerTime = (clamped - layer.start + layer.inTime) * (layer.speed > 0 ? layer.speed : 1);
    if (innerTime < 0) return false;
    const { ctx } = this;
    const innerParent = mul(layerMat, [1, 0, 0, 1, -inner.width / 2, -inner.height / 2]);
    const bg = parseHexColor(inner.bgcolor);
    if (bg[0] > 0.001) {
      ctx.save();
      applyMatTo(ctx, innerParent);
      ctx.fillStyle = parseColor(bg);
      ctx.fillRect(0, 0, inner.width, inner.height);
      ctx.restore();
    }
    this.drawLayers(inner.layers, innerTime, innerParent, playing, depth + 1, shuttered);
    return true;
  }

  private drawEcho(layer: Layer, parentMat: Mat, timeMs: number, delta: MotionDelta, playing: boolean): boolean {
    const { ctx } = this;
    const n = Math.min(12, delta.echoCount);
    ctx.save();
    for (let i = n; i >= 1; i--) {
      const at = timeMs - (delta.echoSeconds * 1000 * i) / n;
      if (at < layer.start) continue;
      const eu = layer.end > layer.start ? Math.max(0, Math.min(1, (at - layer.start) / (layer.end - layer.start))) : 0;
      const alpha = delta.echoAlpha * (1 - i / (n + 1));
      if (alpha <= 0.01) continue;
      ctx.save();
      ctx.globalAlpha *= alpha;
      const em = mul(parentMat, this.localMat(layer, eu, at));
      if (layer.tag === 'text') { applyMatTo(ctx, em); this.drawText(layer, eu); }
      else if (layer.tag === 'shape' || layer.tag === 'drawing') { applyMatTo(ctx, em); this.drawShape(layer, eu, at, playing); }
      else if (layer.tag === 'embedScene') this.drawGroup(layer, em, at, playing, 4, true);
      ctx.restore();
    }
    ctx.restore();
    return true;
  }

  private motionBlur(layer: Layer, u: number): { tune: number; position: boolean; scale: boolean; rotation: boolean } | null {
    for (const e of layer.effects) {
      if (e.hidden) continue;
      const id = effName(e.id);
      if (!id.startsWith('motionblur')) continue;
      const val = (n: string, f: number) => evalAnim(e.props[n], 0, u, f);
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
      const val = (n: string, f: number) => evalAnim(e.props[n], 0, u, f);
      const pt = (n: string, fx: number, fy: number): [number, number] => e.props[n] && (e.props[n].value.length || e.props[n].keys.length) ? [evalAnim(e.props[n], 0, u, fx), evalAnim(e.props[n], 1, u, fy)] : [fx, fy];
      const count = Math.max(1, Math.min(150, Math.round(val('count', id === 'repeat' ? 3 : 5))));
      return {
        kind: id,
        count,
        pos: id === 'repeat' ? pt('offset', 100, 0) : pt('position', 100, 0),
        angle: val('angle', 0),
        scale: val('scale', 1),
        alpha: Math.max(0, Math.min(1, val('alpha', 1))),
        startAngle: val('startAngle', 0),
        sweep: val('sweep', 360),
        radius: val('radius', 150),
        stagger: val('stagger', 0),
      };
    }
    return null;
  }

  private drawRepeated(layer: Layer, layerMat: Mat, parentMat: Mat, u: number, timeMs: number, playing: boolean, depth: number, rep: NonNullable<ReturnType<Renderer['repeatEffect']>>, delta: MotionDelta, shuttered: boolean): boolean {
    const { ctx } = this;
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
        const c = i % cols, r = Math.floor(i / cols);
        const sx = (c - (cols - 1) / 2 + (r % 2 ? rep.stagger : 0)) * rep.pos[0];
        const sy = (r - (rows - 1) / 2) * rep.pos[1];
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
      const m = mul(layerMat, pts[i]);
      const a = Math.pow(rep.alpha, i);
      if (a <= 0.003) continue;
      ctx.save();
      ctx.globalAlpha *= a;
      const ok = this.drawContent(layer, m, parentMat, u, timeMs, playing, depth + 1, delta, shuttered);
      ctx.restore();
      drew = drew || ok;
    }
    return drew;
  }

  private tileEffect(layer: Layer, u: number): { zoom: number; phase: number; mirror: boolean; vertoffs: boolean; angle: number } | null {
    for (const e of layer.effects) {
      if (e.hidden) continue;
      const id = effName(e.id);
      if (id !== 'tile' && id !== 'tiles') continue;
      const val = (n: string, f: number) => evalAnim(e.props[n], 0, u, f);
      const zoom = Math.max(0.005, Math.min(20, val('scale', val('zoom', 1))));
      const phase = val('phase', val('offset', 0));
      return {
        zoom, phase,
        mirror: val('mirror', 1) >= 0.5,
        vertoffs: val('vertoffs', val('vertical', 0)) >= 0.5,
        angle: val('angle', 0),
      };
    }
    return null;
  }

  private drawTiled(layer: Layer, layerMat: Mat, parentMat: Mat, u: number, timeMs: number, playing: boolean, depth: number, tile: ReturnType<Renderer['tileEffect']> & object, shuttered: boolean): boolean {
    const { ctx } = this;
    const inner = layer.innerScene;
    const [sw, sh] = this.layerSize(layer, u);
    const cw = (layer.tag === 'embedScene' && inner ? inner.width : sw) * tile.zoom;
    const ch = (layer.tag === 'embedScene' && inner ? inner.height : sh) * tile.zoom;
    if (!(cw > 0) || !(ch > 0)) return false;
    const full = mul(parentMat, layerMat);
    const det = full[0] * full[3] - full[1] * full[2];
    const inv: Mat = Math.abs(det) > 1e-9 ? [
      full[3] / det, -full[1] / det, -full[2] / det, full[0] / det,
      (full[2] * full[5] - full[3] * full[4]) / det,
      (full[1] * full[4] - full[0] * full[5]) / det,
    ] : IDENT;
    const pts: [number, number][] = [[0, 0], [this.canvas.width, 0], [this.canvas.width, this.canvas.height], [0, this.canvas.height]].map(([x, y]) => [inv[0] * x + inv[2] * y + inv[4], inv[1] * x + inv[3] * y + inv[5]]);
    let minX = Math.min(...pts.map((p) => p[0])), maxX = Math.max(...pts.map((p) => p[0]));
    let minY = Math.min(...pts.map((p) => p[1])), maxY = Math.max(...pts.map((p) => p[1]));
    if (!Number.isFinite(minX) || !Number.isFinite(maxX) || !Number.isFinite(minY) || !Number.isFinite(maxY)) return false;
    const rad = deg(tile.angle), ca = Math.cos(rad), sa = Math.sin(rad);
    let gMinX = Infinity, gMaxX = -Infinity, gMinY = Infinity, gMaxY = -Infinity;
    for (const [x, y] of [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]]) {
      const gx = x * ca + y * sa, gy = -x * sa + y * ca;
      gMinX = Math.min(gMinX, gx); gMaxX = Math.max(gMaxX, gx);
      gMinY = Math.min(gMinY, gy); gMaxY = Math.max(gMaxY, gy);
    }
    const phaseX = tile.phase * cw, phaseY = tile.phase * ch;
    let drew = false;
    const c0 = Math.floor((gMinX - phaseX) / cw) - 1, c1 = Math.ceil((gMaxX - phaseX) / cw) + 1;
    const r0 = Math.floor((gMinY - phaseY) / ch) - 1, r1 = Math.ceil((gMaxY - phaseY) / ch) + 1;
    if (c1 - c0 > 24 || r1 - r0 > 24) return false;
    for (let row = r0; row <= r1; row++) {
      for (let col = c0; col <= c1; col++) {
        let gx = col * cw + phaseX, gy = row * ch + phaseY;
        if (tile.vertoffs && (((row % 2) + 2) % 2 === 1)) gx += cw / 2;
        const rx = gx * ca - gy * sa, ry = gx * sa + gy * ca;
        const sx = tile.mirror && (((col % 2) + 2) % 2 === 1) ? -1 : 1;
        const sy = tile.mirror && (((row % 2) + 2) % 2 === 1) ? -1 : 1;
        const cell: Mat = [ca * sx, sa * sx, -sa * sy, ca * sy, rx, ry];
        const m = mul(layerMat, cell);
        const delta = this.motion(layer, timeMs);
        ctx.save();
        const ok = this.drawContent(layer, m, parentMat, u, timeMs, playing, depth + 1, delta, shuttered);
        ctx.restore();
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
      const val = (n: string, f: number) => evalAnim(e.props[n], 0, u, f);
      const start = val('start', 0), end = val('end', 1), angle = val('angle', 90);
      const p = Math.max(0, Math.min(1, end - start));
      if (p >= 0.999) return null;
      return { start, p, angle };
    }
    return null;
  }

  private clipWipe(layer: Layer, u: number, wipe: { start: number; p: number; angle: number }) {
    const { ctx } = this;
    const [w, h] = this.layerSize(layer, u);
    const hw = Math.max(w, 200) / 2, hh = Math.max(h, 200) / 2;
    const rad = deg(wipe.angle), dx = Math.cos(rad), dy = Math.sin(rad);
    const corners: [number, number][] = [[-hw * 3, -hh * 3], [hw * 3, -hh * 3], [hw * 3, hh * 3], [-hw * 3, hh * 3]];
    const projs = corners.map(([x, y]) => x * dx + y * dy);
    const min = Math.min(...projs), max = Math.max(...projs);
    const lo = min + wipe.start * (max - min), hi = min + (wipe.start + wipe.p) * (max - min);
    let poly = clipPoly(corners, dx, dy, lo, true);
    poly = clipPoly(poly, dx, dy, hi, false);
    if (!poly.length) { ctx.beginPath(); ctx.rect(0, 0, 0, 0); ctx.clip(); return; }
    ctx.beginPath();
    ctx.moveTo(poly[0][0], poly[0][1]);
    for (let i = 1; i < poly.length; i++) ctx.lineTo(poly[i][0], poly[i][1]);
    ctx.closePath();
    ctx.clip();
  }

  private clipDrawingProgress(layer: Layer, u: number) {
    for (const e of layer.effects) {
      if (e.hidden) continue;
      const id = effName(e.id);
      if (id !== 'drawing.progress' && id !== 'drawingprogress') continue;
      const val = (n: string, f: number) => evalAnim(e.props[n], 0, u, f);
      let start = val('start', 0), end = val('end', 1);
      if (e.props.start && (e.props.start.value[0] ?? 0) > 1.01 || (end > 1.01)) { start /= 100; end /= 100; }
      start = Math.max(0, Math.min(1, start)); end = Math.max(0, Math.min(1, end));
      if (start <= 0 && end >= 1) continue;
      const { ctx } = this;
      const [w, h] = this.layerSize(layer, u);
      const hw = Math.max(w, 200) / 2 * 2, hh = Math.max(h, 200) / 2 * 2;
      const p = Math.max(0, end - start);
      ctx.beginPath();
      ctx.rect(hw * (start * 1.0 - 0.5), -hh, hw * Math.max(0, p), hh * 2);
      ctx.clip();
      return;
    }
  }

  private buildFilter(layer: Layer, u: number): string {
    const parts: string[] = [];
    let alphaMul = 1;
    for (const e of layer.effects) {
      if (e.hidden) continue;
      const id = effName(e.id);
      const val = (n: string, f: number) => evalAnim(e.props[n], 0, u, f);
      if (id === 'blink' || id === 'blink2') {
        const freq = Math.max(0, val('freq', val('frequency', 2)));
        const sec = (u * (layer.end - layer.start)) / 1000;
        if (freq > 0 && ((sec * freq) % 1) >= 0.5) alphaMul *= 0;
        continue;
      }
      if (id === 'flicker' || id === 'flicker2') {
        const speed = Math.max(0, val('freq', val('speed', 7)));
        const mag = Math.max(0, Math.min(1, val('mag', val('intensity', 0.75))));
        const seed = val('seed', 0);
        const sec = (u * (layer.end - layer.start)) / 1000;
        const w = wave(sec * speed + seed, val('basis', 1));
        alphaMul *= Math.max(0, 1 - mag * (0.5 - 0.5 * w));
        continue;
      }
      switch (id) {
        case 'exposure': {
          const ev = Math.max(-5, Math.min(5, val('exposure', val('stops', 0))));
          if (Math.abs(ev) > 0.001) parts.push(`brightness(${(2 ** ev).toFixed(4)})`);
          const gamma = Math.max(0.1, Math.min(10, val('gamma', 1)));
          const offset = val('offset', 0);
          if (Math.abs(gamma - 1) > 0.001) parts.push(`contrast(${gamma.toFixed(3)})`);
          if (Math.abs(offset) > 0.001) parts.push(`brightness(${(1 + offset).toFixed(3)})`);
          break;
        }
        case 'satvib':
        case 'saturationvibrance': {
          const sat = val('saturation', 1), vib = val('vib', val('vibrance', 1));
          const total = (sat - 1) + (vib - 1);
          if (Math.abs(total) > 0.001) parts.push(`saturate(${Math.max(0, 1 + total).toFixed(3)})`);
          break;
        }
        case 'brightnesscontrast':
        case 'brightcont':
        case 'brightcont2': {
          const b = val('brightness', 0), c = val('contrast', 0);
          if (Math.abs(b) > 0.001) parts.push(`brightness(${Math.max(0, 1 + b).toFixed(3)})`);
          if (Math.abs(c) > 0.001) parts.push(`contrast(${Math.max(0, 1 + c).toFixed(3)})`);
          break;
        }
        case 'huesaturation':
        case 'hueshift':
        case 'hsl': {
          const hue = val('hue', val('hueshift', 0)), sat = val('saturation', 0);
          if (Math.abs(hue) > 0.01) parts.push(`hue-rotate(${hue.toFixed(1)}deg)`);
          if (Math.abs(sat) > 0.001) parts.push(`saturate(${Math.max(0, 1 + sat).toFixed(3)})`);
          break;
        }
        case 'blur':
        case 'gaussianblur':
        case 'boxblur':
        case 'boxblur2':
        case 'boxblur3':
        case 'fastboxblur':
        case 'lensblur':
        case 'lensblur2':
        case 'lensblurobs': {
          const r = val('radius', val('blur', val('strength', 0)));
          if (r > 0.05) parts.push(`blur(${Math.min(r, 80).toFixed(1)}px)`);
          break;
        }
        case 'fade':
        case 'opacity': {
          const a = val('opacity', 1);
          alphaMul *= Math.max(0, Math.min(1, a > 2 ? a / 100 : a));
          break;
        }
        case 'invert': {
          const amount = Math.max(0, Math.min(1, val('amount', 1)));
          if (amount > 0.001) parts.push(`invert(${amount.toFixed(3)})`);
          break;
        }
        case 'grayscale':
        case 'desaturate': {
          const amount = Math.max(0, Math.min(1, val('amount', 1)));
          if (amount > 0.001) parts.push(`grayscale(${amount.toFixed(3)})`);
          break;
        }
        case 'sepia': {
          const amount = Math.max(0, Math.min(1, val('amount', 1)));
          if (amount > 0.001) parts.push(`sepia(${amount.toFixed(3)})`);
          break;
        }
        case 'colortemperature':
        case 'temperature': {
          const t = val('temperature', 0);
          if (Math.abs(t) > 0.001) parts.push(`sepia(${Math.min(1, Math.abs(t) * 0.5 + 0.15).toFixed(3)}) hue-rotate(${t >= 0 ? -12 : 170}deg) saturate(${t >= 0 ? 1.15 : 1.05})`);
          break;
        }
        case 'colorize':
        case 'colortint':
        case 'tint': {
          const amount = Math.max(0, Math.min(1, val('amount', 0.5)));
          if (amount > 0.001) parts.push(`sepia(${(amount * 0.8).toFixed(3)}) hue-rotate(${(val('hue', 0) * 360).toFixed(0)}deg) saturate(${(1 + amount * 2).toFixed(2)})`);
          break;
        }
        case 'threshold': {
          const amt = Math.max(0, Math.min(1, val('threshold', val('level', 0.5))));
          parts.push(`contrast(${(1 + amt * 8).toFixed(2)}) brightness(${(1.2 - amt * 0.4).toFixed(2)})`);
          break;
        }
        case 'posterize': {
          const lv = Math.max(2, Math.min(64, val('stepCount', val('levels', 8))));
          parts.push(`contrast(${(lv / 8).toFixed(2)}) saturate(${(0.6 + lv / 32).toFixed(2)})`);
          break;
        }
        case 'dropshadow':
        case 'shadow':
        case 'dropshadow.custom': {
          const x = val('x', 0), y = val('y', 0);
          const blur = Math.max(0, val('strength', val('blur', 0)) * 40);
          const alpha = Math.max(0, Math.min(1, val('alpha', val('opacity', 0.5))));
          const c = animRGBA(e.props.colorshadow ?? e.props.color, u, [alpha, 0, 0, 0]);
          parts.push(`drop-shadow(${x.toFixed(1)}px ${y.toFixed(1)}px ${blur.toFixed(1)}px rgba(${Math.round(c[1] * 255)},${Math.round(c[2] * 255)},${Math.round(c[3] * 255)},${Math.max(0, Math.min(1, c[0] * alpha || alpha))}))`);
          break;
        }
        case 'outline':
        case 'glow':
        case 'softglow':
        case 'lightglow':
        case 'deepglow':
        case 'darkglow': {
          const r = Math.max(0, val('radius', val('blur', val('strength', 4))));
          if (r > 0.05) parts.push(`drop-shadow(0 0 ${Math.min(r, 60).toFixed(1)}px rgba(255,255,255,0.55))`);
          break;
        }
      }
    }
    if (alphaMul < 0.999) this.ctx.globalAlpha *= alphaMul;
    return parts.join(' ');
  }

  private drawOverlays(layer: Layer, u: number, _timeMs: number) {
    const { ctx } = this;
    for (const e of layer.effects) {
      if (e.hidden) continue;
      if (effName(e.id) !== 'vignette') continue;
      const val = (n: string, f: number) => evalAnim(e.props[n], 0, u, f);
      const strength = Math.max(0, val('strength', 0.5));
      if (strength <= 0.001) continue;
      const [w, h] = this.layerSize(layer, u);
      const r = Math.hypot(w, h) / 2;
      const g = ctx.createRadialGradient(0, 0, r * 0.25, 0, 0, r);
      const c = animRGBA(e.props.overlaycolor ?? e.props.color, u, [1, 0, 0, 0]);
      g.addColorStop(0, `rgba(${Math.round(c[1] * 255)},${Math.round(c[2] * 255)},${Math.round(c[3] * 255)},0)`);
      g.addColorStop(1, `rgba(${Math.round(c[1] * 255)},${Math.round(c[2] * 255)},${Math.round(c[3] * 255)},${Math.max(0, Math.min(1, strength))})`);
      ctx.save();
      ctx.fillStyle = g;
      ctx.fillRect(-w / 2 - 2, -h / 2 - 2, w + 4, h + 4);
      ctx.restore();
    }
  }

  private layerSize(layer: Layer, u: number): [number, number] {
    const size = layer.props.size;
    if (size && (size.value.length || size.keys.length)) {
      // Alight/AM store shape size as half-extents; our local space uses full extents.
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

  private shapeGeometry(layer: Layer, u: number): { path: Path2D; evenOdd: boolean; w: number; h: number } {
    const [w, h] = this.layerSize(layer, u);
    const hw = w / 2, hh = h / 2;
    const path = new Path2D();
    if (layer.outline) {
      let exclude = false;
      for (const c of layer.outline.contours) {
        if (c.exclude) exclude = true;
        if (c.d) {
          try { path.addPath(new Path2D(c.d)); } catch { }
        } else if (c.knots && c.knots.length) {
          const pts = c.knots.map((k) => {
            const p = [evalAnim(k.p, 0, u, 0), evalAnim(k.p, 1, u, 0)];
            const inn = [evalAnim(k.in, 0, u, 0), evalAnim(k.in, 1, u, 0)];
            const out = [evalAnim(k.out, 0, u, 0), evalAnim(k.out, 1, u, 0)];
            return { p, inn, out };
          });
          path.moveTo(pts[0].p[0], pts[0].p[1]);
          const count = pts.length;
          const segs = c.closed ? count : count - 1;
          for (let i = 0; i < segs; i++) {
            const a = pts[i], b = pts[(i + 1) % count];
            path.bezierCurveTo(a.p[0] + a.out[0], a.p[1] + a.out[1], b.p[0] + b.inn[0], b.p[1] + b.inn[1], b.p[0], b.p[1]);
          }
          if (c.closed) path.closePath();
        }
      }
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
      path.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) path.lineTo(pts[i][0], pts[i][1]);
      if (closed) path.closePath();
    };
    const polar = (r: number, degrees: number): [number, number] => {
      const a = deg(degrees); return [r * Math.cos(a), -r * Math.sin(a)];
    };
    if (s === '.circle' || s === '.ellipse' || s === '.oval') {
      path.ellipse(0, 0, hw, hh, 0, 0, Math.PI * 2);
    } else if (s === '.roundrect' || s === '.rr' || s === 'roundedrect' || s === '.stamp') {
      const r = Math.max(0, Math.min(N('cornerRadius', 25), hw, hh));
      roundRectPath(path, -hw, -hh, w, h, r);
    } else if (s === '.plus') {
      const stem = Math.max(0, Math.min(N('stemSize', 50) / 2, hw, hh));
      poly([[-stem, -hh], [stem, -hh], [stem, -stem], [hw, -stem], [hw, stem], [stem, stem], [stem, hh], [-stem, hh], [-stem, stem], [-hw, stem], [-hw, -stem], [-stem, -stem]]);
    } else if (s === '.triangle') {
      poly([P('p1', -100, 100), P('p2', 0, -100), P('p3', 100, 100)], N('closed', 1) !== 0);
    } else if (s === '.quad') {
      poly([P('p1', -100, -100), P('p2', 50, -100), P('p3', 100, 100), P('p4', -100, 100)], N('closed', 1) !== 0);
    } else if (s === '.penta') {
      poly([P('p1', -100, -100), P('p2', 0, -100), P('p3', 0, 0), P('p4', 100, 100), P('p5', -100, 100)], N('closed', 1) !== 0);
    } else if (s === '.line') {
      poly([P('p1', -100, 100), P('p2', 100, -100)], false);
    } else if (s === '.poly') {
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
      path.moveTo(start[0], start[1]);
      for (let k = 0; k < points; k++) {
        const a = 90 + off + k * 2 * half;
        const tip = polar(outer, a), before = polar(inner, a - half), after = polar(inner, a + half), along = polar(handle, a + 90);
        path.bezierCurveTo(before[0], before[1], tip[0] - along[0], tip[1] - along[1], tip[0], tip[1]);
        path.bezierCurveTo(tip[0] + along[0], tip[1] + along[1], after[0], after[1], after[0], after[1]);
      }
      path.closePath();
    } else if (s === '.arc' || s === '.pie') {
      const r = N('radius', 100);
      const start = N('startAngle', s === '.pie' ? 45 : 0), end = N('endAngle', 90);
      let sweep = ((start - end) % 360 + 360) % 360;
      sweep = -sweep;
      const p0 = polar(r, start);
      if (s === '.pie') { path.moveTo(0, 0); path.lineTo(p0[0], p0[1]); } else path.moveTo(p0[0], p0[1]);
      arcToPath(path, r, r, start, sweep);
      if (s === '.pie' || N('closed', 0) !== 0) path.closePath();
    } else if (s === '.moon') {
      const r = N('radius', 100), offset = N('offset', 250);
      const cut = Math.max(-1, Math.min(1, 1 - offset / 500)) * r;
      path.moveTo(0, -r);
      arcToPath(path, r, r, 90, 180);
      arcToPath(path, cut, r, 270, -180);
      path.closePath();
    } else if (s === '.teardrop') {
      const radius = N('radius', 100), tail = N('tail', 200), squeeze = Math.max(N('squeeze', 2.5), 0.01), tipHalf = N('tailWidth', 0);
      const cx = radius / squeeze, cy = -tail / squeeze, k = 0.5522848;
      path.moveTo(radius, 0);
      path.bezierCurveTo(radius, -k * radius, cx, cy, tipHalf, -tail);
      path.lineTo(-tipHalf, -tail);
      path.bezierCurveTo(-cx, cy, -radius, -k * radius, -radius, 0);
      arcToPath(path, radius, radius, 180, 180);
      path.closePath();
    } else if (s === '.callout.roundrect') {
      const r = Math.max(0, Math.min(N('cornerRadius', 25), hw, hh));
      roundRectPath(path, -hw, -hh, w, h, r);
      const tail = P('tail', -50, 150), tw = Math.max(0, N('tailWidth', 40));
      path.moveTo(tail[0] - tw / 2, tail[1]);
      path.lineTo(tail[0] + tw / 2, tail[1]);
      path.lineTo(Math.max(-hw, Math.min(hw, tail[0])), Math.min(hh, Math.max(-hh, tail[1] - Math.hypot(tail[0], tail[1]) * 0)));
      path.closePath();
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
          [start[0] + nx * lw / 2, start[1] + ny * lw / 2],
          [bx + nx * lw / 2, by + ny * lw / 2],
          [bx + nx * hwHead, by + ny * hwHead],
          end,
          [bx - nx * hwHead, by - ny * hwHead],
          [bx - nx * lw / 2, by - ny * lw / 2],
          [start[0] - nx * lw / 2, start[1] - ny * lw / 2],
        ]);
      } else {
        poly([
          [start[0] + nx * lw / 2, start[1] + ny * lw / 2],
          [end[0] + nx * lw / 2, end[1] + ny * lw / 2],
          [end[0] - nx * lw / 2, end[1] - ny * lw / 2],
          [start[0] - nx * lw / 2, start[1] - ny * lw / 2],
        ]);
      }
    } else if (s === '.heart') {
      path.moveTo(0, hh * 0.75);
      path.bezierCurveTo(-hw * 1.2, 0, -hw * 0.6, -hh, 0, -hh * 0.35);
      path.bezierCurveTo(hw * 0.6, -hh, hw * 1.2, 0, 0, hh * 0.75);
      path.closePath();
    } else {
      path.rect(-hw, -hh, w, h);
    }
    return { path, evenOdd: false, w, h };
  }

  private keyedMedia(res: MediaResource, layer: Layer, u: number): CanvasImageSource | null {
    let keyEff: Effect | null = null, kind = '';
    for (const e of layer.effects) {
      if (e.hidden) continue;
      const id = effName(e.id);
      if (id === 'chromakey' || id === 'chromakey-adv' || id === 'lumakey' || id === 'lumakey2' || id === 'lumakey3') { keyEff = e; kind = id.startsWith('luma') ? 'luma' : 'chroma'; break; }
    }
    if (!keyEff) return (res.image as CanvasImageSource) ?? null;
    if (!res.image) return null;
    const val = (n: string, f: number) => evalAnim(keyEff!.props[n], 0, u, f);
    const key = kind === 'chroma'
      ? `c:${val('threshold', 0.2).toFixed(3)}:${val('feather', val('softness', 0.1)).toFixed(3)}:${val('invert', 0)}:${animRGBA(keyEff.props.keyColor, u, [1, 0, 1, 0]).map((x) => x.toFixed(2)).join(',')}`
      : `l:${val('threshold', 0.5).toFixed(3)}:${val('feather', val('softness', 0.05)).toFixed(3)}:${val('invert', 0)}`;
    let cache = this.keyedCache.get(res.image);
    if (!cache) { cache = new Map(); this.keyedCache.set(res.image, cache); }
    const hit = cache.get(key);
    if (hit) return hit;
    const src = res.image as ImageBitmap | HTMLImageElement;
    const iw = res.width || (src as HTMLImageElement).naturalWidth || (src as ImageBitmap).width;
    const ih = res.height || (src as HTMLImageElement).naturalHeight || (src as ImageBitmap).height;
    if (!(iw > 0) || !(ih > 0)) return src as unknown as CanvasImageSource;
    const c = document.createElement('canvas');
    c.width = iw; c.height = ih;
    const cx = c.getContext('2d', { willReadFrequently: true });
    if (!cx) return src as unknown as CanvasImageSource;
    cx.drawImage(src, 0, 0, iw, ih);
    try {
      const img = cx.getImageData(0, 0, iw, ih);
      const d = img.data;
      if (kind === 'chroma') {
        const kc = animRGBA(keyEff.props.keyColor, u, [1, 0, 1, 0]);
        const kr = kc[1], kg = kc[2], kb = kc[3];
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
      cx.putImageData(img, 0, 0);
    } catch { /* tainted canvas: fall back to raw image */ return src as unknown as CanvasImageSource; }
    cache.set(key, c);
    return c;
  }

  private pixelBlock(layer: Layer, u: number, w: number, h: number): number | null {
    for (const e of layer.effects) {
      if (e.hidden) continue;
      const id = effName(e.id);
      if (id === 'pixelate' || id === 'pixelate2') {
        const size = evalAnim(e.props.size ?? e.props.blockSize, 0, u, 20);
        if (size > 0.5) return size;
      } else if (id === 'mosaic') {
        const size = evalAnim(e.props.size ?? e.props.count ?? e.props.cellSize, 0, u, 10);
        if (size > 0.5) return Math.max(w, h) / Math.max(1, Math.min(500, size));
      }
    }
    return null;
  }

  private drawShape(layer: Layer, u: number, timeMs: number, playing: boolean): boolean {
    const { ctx } = this;
    const geom = this.shapeGeometry(layer, u);
    const { path, w, h } = geom;
    if (w <= 0 || h <= 0) return false;
    const rule: CanvasFillRule = geom.evenOdd ? 'evenodd' : 'nonzero';
    const x = -w / 2, y = -h / 2;
    const mediaUri = layer.fillImage || layer.fillVideo;
    let drew = false;
    if (layer.fillType === 'media' || mediaUri) {
      const res = this.media.get(mediaUri);
      ctx.save();
      ctx.clip(path, rule);
      if (res && res.kind === 'image' && res.image) {
        const src = this.keyedMedia(res, layer, u);
        if (src) {
          const block = this.pixelBlock(layer, u, w, h);
          if (block && block > 1) {
            const pw = Math.max(1, Math.min(512, Math.floor(w / block))), ph = Math.max(1, Math.min(512, Math.floor(h / block)));
            const tmp = this.pixelCanvas || (this.pixelCanvas = document.createElement('canvas'));
            if (tmp.width !== pw || tmp.height !== ph) { tmp.width = pw; tmp.height = ph; }
            const tctx = tmp.getContext('2d');
            if (tctx) {
              tctx.clearRect(0, 0, pw, ph);
              drawCover(tctx, src, res.width, res.height, 0, 0, pw, ph, layer.mediaFillMode, layer.mediaCrop);
              ctx.save();
              ctx.imageSmoothingEnabled = false;
              ctx.drawImage(tmp, x, y, w, h);
              ctx.restore();
            }
          } else drawCover(ctx, src, res.width, res.height, x, y, w, h, layer.mediaFillMode, layer.mediaCrop);
        }
      } else if (res && res.kind === 'video' && res.video) {
        const v = res.video;
        const target = Math.max(0, (timeMs - layer.start + layer.inTime) / 1000 * layer.speed);
        if (v.readyState >= 2 && !res.missing) {
          if (!playing || Math.abs(v.currentTime - target) > 0.25) {
            const max = Number.isFinite(v.duration) ? Math.max(0, v.duration - 0.02) : target;
            try { v.currentTime = Math.min(max, target); } catch { }
          }
          drawCover(ctx, v, v.videoWidth || res.width || 1280, v.videoHeight || res.height || 720, x, y, w, h, layer.mediaFillMode, layer.mediaCrop);
        }
      } else {
        this.drawPlaceholder(x, y, w, h, mediaUri ? mediaFilename(mediaUri) : layer.label);
      }
      ctx.restore();
      drew = true;
    } else if (layer.fillType !== 'none') {
      ctx.fillStyle = animColor(layer.fillColor, u, 'rgba(255,255,255,1)');
      ctx.fill(path, rule);
      drew = true;
    }
    if (layer.stroke) {
      const size = Math.abs(evalAnim(layer.stroke.size, 0, u, 4));
      if (size > 0.001) {
        ctx.save();
        ctx.strokeStyle = animColor(layer.stroke.color, u, 'rgba(255,255,255,1)');
        ctx.lineWidth = size;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.stroke(path);
        ctx.restore();
        drew = true;
      }
    }
    return drew;
  }

  private drawPlaceholder(x: number, y: number, w: number, h: number, label: string) {
    const { ctx } = this;
    ctx.save();
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    roundRect(ctx, x, y, w, h, Math.min(w, h) * 0.04);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = Math.max(1, Math.min(w, h) * 0.008);
    ctx.setLineDash([Math.max(4, w * 0.02), Math.max(4, w * 0.015)]);
    ctx.stroke();
    ctx.setLineDash([]);
    const fs = Math.max(8, Math.min(w, h) * 0.07);
    ctx.font = `600 ${fs}px system-ui, sans-serif`;
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const trimmed = label.length > 26 ? label.slice(0, 23) + '…' : label;
    ctx.fillText(trimmed, 0, 0);
    ctx.restore();
  }

  private drawText(layer: Layer, u: number): boolean {
    const txt = layer.text;
    if (!txt || !txt.content) return false;
    const { ctx } = this;
    let letterSpacing = txt.letterSpacing, lineSpacing = txt.lineSpacing;
    for (const e of layer.effects) {
      if (e.hidden) continue;
      const id = effName(e.id);
      if (id !== 'textspacing') continue;
      const val = (n: string, f: number) => evalAnim(e.props[n], 0, u, f);
      letterSpacing = val('letterspacing', letterSpacing);
      lineSpacing = val('linespacing', lineSpacing);
    }
    let content = txt.content;
    for (const e of layer.effects) {
      if (e.hidden) continue;
      const id = effName(e.id);
      if (id === 'counter' || id === 'countupdown') {
        const add = evalAnim(e.props.offset ?? e.props.add, 0, u, 0);
        const mul = evalAnim(e.props.scale ?? e.props.multiply, 0, u, 1);
        content = content.replace(/-?\d+(?:\.\d+)?/g, (m) => {
          const v = Number(m) * mul + add;
          const dec = (m.split('.')[1] || '').length;
          return Number.isFinite(v) ? v.toFixed(dec) : m;
        });
      }
    }
    ctx.save();
    ctx.font = `${txt.italic ? 'italic ' : ''}${txt.weight} ${txt.size}px ${txt.font}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    const fill = animColor(layer.fillColor, u, 'rgba(255,255,255,1)');
    const wrapWidth = txt.wrapWidth || 0;
    const lines = wrapLines(ctx, content, wrapWidth);
    const lineH = txt.size * Math.max(0.5, lineSpacing || 1.15);
    const totalH = lines.length * lineH;
    interface Glyph { ch: string; x: number; y: number; adv: number; line: number; char: number; word: number; charIndex: number; }
    const glyphs: Glyph[] = [];
    let charIndex = 0, wordIndex = -1, inWord = false;
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      const lineWidth = ctx.measureText(line).width + Math.max(0, line.length - 1) * letterSpacing;
      const lineX = txt.align === 'left' ? -wrapWidth / 2 : txt.align === 'right' ? wrapWidth / 2 - lineWidth : -lineWidth / 2;
      const baselineY = -totalH / 2 + lineH * (li + 0.5);
      let cx = lineX;
      for (const ch of line) {
        const adv = ctx.measureText(ch).width + letterSpacing;
        const isSpace = /\s/.test(ch);
        if (!isSpace) {
          if (!inWord) { wordIndex++; inWord = true; }
          glyphs.push({ ch, x: cx, y: baselineY, adv, line: li, char: charIndex, word: wordIndex, charIndex });
        } else inWord = false;
        cx += adv;
        charIndex++;
      }
    }
    let revealFrac = 1;
    for (const e of layer.effects) {
      if (e.hidden) continue;
      const id = effName(e.id);
      if (id === 'textprogress' || id === 'textprogress2') {
        const p = evalAnim(e.props.end ?? e.props.progress, 0, u, 1);
        const start = evalAnim(e.props.start, 0, u, 0);
        revealFrac = Math.max(0, Math.min(1, (p - start) / Math.max(1e-6, 1 - start)));
      }
    }
    const totalGlyphs = Math.max(1, glyphs.length);
    const tt = layer.effects.find((e) => !e.hidden && effName(e.id) === 'texttransform');
    if (!tt) {
      ctx.fillStyle = fill;
      for (let gi = 0; gi < glyphs.length; gi++) {
        if ((gi + 1) / totalGlyphs > revealFrac + 1e-6) break;
        const g = glyphs[gi];
        ctx.fillText(g.ch, g.x, g.y);
      }
      ctx.restore();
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
    const kCurveShapes = [0, 5, 3, 1, 2, 4];
    const shape = kCurveShapes[shapeParam];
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
    for (let gi = 0; gi < glyphs.length; gi++) {
      const g = glyphs[gi];
      if ((gi + 1) / totalGlyphs > revealFrac + 1e-6) continue;
      const unit = unitOf(g);
      const idx = idToIdx.get(unit) ?? 0;
      const rank = ranks[idx] ?? 0;
      const w = weightOf(rank);
      const gcx = anchor === 0 ? 0 : g.x + g.adv / 2;
      const gcy = anchor === 0 ? 0 : g.y;
      const moveX = offX * w, moveY = offY * w;
      const sc = 1 + scaleBy * w;
      const vs = Math.max(0, 1 + stretch * w);
      const rot = deg(angle * w);
      let a = Math.max(0, Math.min(1, 1 + alphaParam * w));
      ctx.save();
      ctx.translate(gcx + moveX, gcy * vs + moveY);
      ctx.rotate(rot);
      ctx.scale(sc, sc * vs);
      ctx.translate(-gcx, -gcy);
      ctx.globalAlpha *= a;
      if (useFill && tint[0] > 0.001) {
        const base = layer.fillColor && (layer.fillColor.value.length || layer.fillColor.keys.length) ? animRGBA(layer.fillColor, u, [1, 1, 1, 1]) : [1, 1, 1, 1];
        const mixA = Math.max(0, Math.min(1, tint[0] * w));
        const rr = base.length >= 4 ? base[1] : 1;
        ctx.fillStyle = `rgba(${Math.round((rr * (1 - mixA) + tint[1] * mixA) * 255)},${Math.round((base[2] * (1 - mixA) + tint[2] * mixA) * 255)},${Math.round((base[3] * (1 - mixA) + tint[3] * mixA) * 255)},${a})`;
      } else ctx.fillStyle = fill;
      ctx.fillText(g.ch, g.x, g.y);
      ctx.restore();
    }
    ctx.restore();
    return true;
  }

  private drawGradientOverlay(layer: Layer, u: number) {
    for (const g of layer.effects) {
      if (g.hidden) continue;
      const id = effName(g.id);
      if (id !== 'gradientoverlay2' && id !== 'gradientoverlay') continue;
      const { ctx } = this;
      const geom = this.shapeGeometry(layer, u);
      const { w, h } = geom;
      if (w <= 0 || h <= 0) continue;
      const c1 = animColor(g.props.color1, u, 'rgba(255,255,255,1)');
      const c2 = animColor(g.props.color2, u, 'rgba(0,0,0,1)');
      const alpha = Math.max(0, Math.min(1, evalAnim(g.props.alpha, 0, u, 1)));
      if (alpha <= 0.001) continue;
      const angle = deg(evalAnim(g.props.angle, 0, u, 0));
      const len = Math.hypot(w, h) / 2;
      const cx = Math.cos(angle) * len, cy = Math.sin(angle) * len;
      const grad = ctx.createLinearGradient(-cx, -cy, cx, cy);
      grad.addColorStop(0, c1);
      grad.addColorStop(1, c2);
      ctx.save();
      ctx.globalAlpha *= alpha;
      ctx.fillStyle = grad;
      if (layer.tag === 'text') {
        const [tw, th] = this.layerSize(layer, u);
        ctx.fillRect(-tw / 2, -th / 2, tw, th);
      } else {
        ctx.fill(geom.path, geom.evenOdd ? 'evenodd' : 'nonzero');
      }
      ctx.restore();
      return;
    }
  }
}

export function mediaFilename(uri: string): string {
  const cut = Math.max(uri.lastIndexOf('/'), uri.lastIndexOf('\\'));
  const base = cut >= 0 ? uri.slice(cut + 1) : uri;
  return base.replace(/^amproj:/, '');
}

function roundRectPath(path: Path2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  path.moveTo(x + rr, y);
  path.arcTo(x + w, y, x + w, y + h, rr);
  path.arcTo(x + w, y + h, x, y + h, rr);
  path.arcTo(x, y + h, x, y, rr);
  path.arcTo(x, y, x + w, y, rr);
  path.closePath();
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

// Port of AbsentMotion shapes.cpp ArcTo (angles counter-clockwise due to y-down OnEllipse).
function arcToPath(path: Path2D, rx: number, ry: number, from: number, sweep: number) {
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / 90));
  const step = sweep / n;
  const k = 4 / 3 * Math.tan(deg(step) / 4);
  for (let i = 0; i < n; i++) {
    const d0 = from + step * i, d1 = d0 + step;
    const a0 = deg(d0), a1 = deg(d1);
    const p0x = rx * Math.cos(a0), p0y = -ry * Math.sin(a0);
    const p3x = rx * Math.cos(a1), p3y = -ry * Math.sin(a1);
    path.bezierCurveTo(
      p0x - k * rx * Math.sin(a0), p0y - k * ry * Math.cos(a0),
      p3x + k * rx * Math.sin(a1), p3y + k * ry * Math.cos(a1),
      p3x, p3y,
    );
  }
}

function shuffledRanks(count: number, seed: number): number[] {
  const MASK = (1n << 48n) - 1n;
  const MULT = 0x5DEECE66Dn;
  const scaled = seed * 35432882176;
  const start = 15234322 + scaled;
  const key = Number.isFinite(start) ? BigInt(Math.trunc(Math.max(-9.2e18, Math.min(9.2e18, start)))) : 0n;
  let state = (key ^ MULT) & MASK;
  const next = () => {
    state = (state * MULT + 0xBn) & MASK;
    return Number(state >> 17n);
  };
  const ranks = Array.from({ length: Math.max(0, count) }, (_v, i) => i);
  for (let i = count; i > 1; i--) {
    let j = 0;
    if ((i & -i) === i) {
      j = Math.floor((i * next()) / 2147483648);
    } else {
      let bits = 0;
      do { bits = next(); j = bits % i; } while (bits - j + (i - 1) > 2147483647);
    }
    if (j < i) {
      const tmp = ranks[i - 1]; ranks[i - 1] = ranks[j]; ranks[j] = tmp;
    }
  }
  return ranks;
}

function drawCover(
  ctx: CanvasRenderingContext2D,
  img: CanvasImageSource,
  iw: number, ih: number,
  x: number, y: number, w: number, h: number,
  mode: string,
  crop?: [number, number, number, number] | null,
) {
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

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const paragraphs = text.split(/\r?\n/);
  const out: string[] = [];
  for (const para of paragraphs) {
    if (!maxWidth || ctx.measureText(para).width <= maxWidth) { out.push(para); continue; }
    const words = para.split(/\s+/);
    let line = '';
    for (const word of words) {
      const test = line ? line + ' ' + word : word;
      if (line && ctx.measureText(test).width > maxWidth) {
        out.push(line);
        line = word;
      } else line = test;
    }
    out.push(line);
  }
  return out;
}
