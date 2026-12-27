import { evalAnim, flattenLayers, type Effect, type Scene, type Anim } from './amxml';

export interface EffectParamDef { id: string; type: string; default?: any }
export interface EffectDef {
  id: string;
  params: Record<string, EffectParamDef>;
  paramOrder: string[];
  sksl: string;
  children: string[];
  images: Record<string, string>;
}

export const NATIVE_EFFECT_NAMES = new Set([
  'exposure', 'satvib', 'saturationvibrance', 'brightnesscontrast', 'brightcont', 'brightcont2',
  'huesaturation', 'hueshift', 'hsl', 'invert', 'grayscale', 'desaturate', 'sepia',
  'colortemperature', 'temperature', 'colorize', 'colortint', 'tint', 'threshold', 'posterize',
  'blur', 'gaussianblur', 'boxblur', 'boxblur2', 'boxblur3', 'fastboxblur', 'lensblur', 'lensblur2', 'lensblurobs',
  'dropshadow', 'shadow', 'dropshadow.custom', 'outline', 'glow', 'softglow', 'lightglow', 'deepglow', 'darkglow',
  'vignette', 'gradientoverlay', 'gradientoverlay2', 'chromakey', 'chromakey-adv', 'lumakey', 'lumakey2', 'lumakey3',
  'pixelate', 'pixelate2', 'mosaic', 'motionblur', 'motionblur2', 'motionblur3', 'motionblur4',
  'wipe', 'wipe2', 'tile', 'tiles', 'repeat', 'repeat.line', 'repeat.grid', 'repeat.radial', 'repeat.scatter',
  'flip', 'flip2', 'flip3', 'blink', 'blink2', 'flicker', 'flicker2', 'spinblur', 'spinblur2',
  'zoomblur', 'zoomblur2', 'zoomblur3', 'echo', 'timequant', 'drawing.progress', 'drawingprogress',
  'texttransform', 'textspacing', 'textprogress', 'textprogress2', 'counter', 'countupdown', 'particles',
  'shake', 'shake2', 'autoshake', 'swing', 'swing2', 'oscillate', 'oscillate2', 'oscillate3',
  'pulsate', 'pulsate2', 'pulsesize', 'pulseopacity', 'pulseopacity2', 'spin', 'stretch', 'stretch2',
  'scaleassist', 'randomdisplace', 'randomjitter', 'jitter',
  'textrandomizer', 'textrand', 'timecode', 'stroketaper', 'strokecolor', 'drawing.stroketaper', 'drawing.strokecolor',
  'movealongpath', 'movealongpath2', 'movealongpath3', 'effect.movealongpath', 'repeatalongpath', 'repeat.path',
  'scatterfield', 'shapefield', 'parenthelper', 'backdrop', 'lift',
  'textpath', 'textshake', 'textblips', 'textphysics', 'collider2d', 'fontweight',
]);

const SKSL_PREFERRED_NAMES = new Set(['flip', 'flip2', 'flip3', 'spinblur', 'spinblur2', 'zoomblur', 'zoomblur2', 'zoomblur3', 'stretch', 'stretch2', 'colorize', 'hsl', 'hueshift', 'temperature', 'colortemperature', 'threshold', 'posterize', 'lensblur', 'lensblur2', 'lensblurobs']);
const SUPPORTED_SKSL_CHILDREN = ['image', 'blurred', 'bright', 'backdrop', 'below', 'palette', 'thresholds', 'extent', 'glyphs', 'wide', 'wider'];
const defs = new Map<string, EffectDef | null>();
let foreignPromise: Promise<Record<string, any>> | null = null;
const foreignSync: Record<string, any> = {};

export function targetNameFor(id: string): string {
  const rule = foreignSync[id];
  if (rule && rule.to) return String(rule.to);
  return effShort(id);
}

export function effShort(id: string): string {
  return id.replace(/^(?:com\.alightcreative\.(?:effects\.)?|absent\.)/, '').toLowerCase();
}

function getForeign(): Promise<Record<string, any>> {
  if (!foreignPromise) {
    foreignPromise = fetch('/effects/foreign.json')
      .then((r) => (r.ok ? r.json() : {}))
      .then((j) => { Object.assign(foreignSync, j); return j as Record<string, any>; })
      .catch(() => ({}));
  }
  return foreignPromise;
}

function parseColorDefault(v: any): number[] {
  if (typeof v === 'string' && v.startsWith('#')) {
    const h = v.slice(1);
    if (h.length === 8) {
      const n = parseInt(h, 16);
      return [((n >>> 16) & 255) / 255, ((n >>> 8) & 255) / 255, (n & 255) / 255, ((n >>> 24) & 255) / 255];
    }
    if (h.length === 6) {
      const n = parseInt(h, 16);
      return [((n >>> 16) & 255) / 255, ((n >>> 8) & 255) / 255, (n & 255) / 255, 1];
    }
  }
  return [1, 1, 1, 1];
}

function defaultValues(def: EffectParamDef): number[] {
  const v = def.default;
  switch (def.type) {
    case 'color': return parseColorDefault(v);
    case 'point': return Array.isArray(v) ? [Number(v[0]) || 0, Number(v[1]) || 0] : [0, 0];
    case 'bool': return [v === true || v === 'true' || v === 1 || v === '1' ? 1 : 0];
    default: {
      if (typeof v === 'number') return [v];
      if (typeof v === 'boolean') return [v ? 1 : 0];
      if (typeof v === 'string') { const n = Number(v); return [Number.isFinite(n) ? n : 0]; }
      if (Array.isArray(v)) return v.map((x) => Number(x) || 0);
      return [0];
    }
  }
}

function parseSetValue(def: EffectParamDef | undefined, v: any): number[] {
  if (def) return defaultValues({ ...def, default: v });
  if (typeof v === 'boolean') return [v ? 1 : 0];
  if (typeof v === 'string' && v.startsWith('#')) return parseColorDefault(v);
  if (typeof v === 'string' && v.includes(',')) return v.split(',').map((x) => Number(x.trim()) || 0);
  const n = Number(v);
  return [Number.isFinite(n) ? n : 0];
}

export function getEffectDef(name: string): EffectDef | null {
  return defs.get(name) ?? null;
}

export const effectImageCache = new Map<string, any>();

export async function prefetchEffectImages(ck: any): Promise<void> {
  const jobs: Promise<void>[] = [];
  for (const def of defs.values()) {
    if (!def) continue;
    for (const [name, file] of Object.entries(def.images)) {
      const key = `${def.id}:${name}:${file}`;
      if (effectImageCache.has(key)) continue;
      jobs.push(fetch(`/effects/${file}`).then((r) => r.arrayBuffer()).then((buf) => {
        const img = ck.MakeImageFromEncoded(new Uint8Array(buf));
        if (img) effectImageCache.set(key, img);
      }).catch(() => { }));
    }
  }
  await Promise.all(jobs);
}

const SKSL_SHADER_ALIAS: Record<string, string> = { volumetricclouds: 'clouds' };

async function loadDef(name: string): Promise<void> {
  if (defs.has(name)) return;
  defs.set(name, null);
  try {
    const r = await fetch(`/effects/${encodeURIComponent(name)}.json`);
    if (!r.ok) return;
    const j = await r.json();
    if (!j || typeof j !== 'object') return;
    let src = j;
    if (!j.sksl) {
      const aliasFrom = SKSL_SHADER_ALIAS[name];
      if (!aliasFrom) {
        const params: Record<string, EffectParamDef> = {};
        const paramOrder: string[] = [];
        for (const p of j.params ?? []) {
          if (!p || !p.id) continue;
          params[p.id] = { id: p.id, type: p.type ?? 'float', default: p.default };
          paramOrder.push(p.id);
        }
        defs.set(name, { id: j.id ?? name, params, paramOrder, sksl: '', children: [], images: {} });
        return;
      }
      const cr = await fetch(`/effects/${encodeURIComponent(aliasFrom)}.json`);
      if (!cr.ok) return;
      src = await cr.json();
      if (!src || !src.sksl) return;
    }
    const params: Record<string, EffectParamDef> = {};
    const paramOrder: string[] = [];
    const addParams = (list: any[]) => {
      for (const p of list ?? []) {
        if (!p || !p.id) continue;
        if (!params[p.id]) paramOrder.push(p.id);
        params[p.id] = { id: p.id, type: p.type ?? 'float', default: p.default };
      }
    };
    addParams(src.params);
    if (src !== j) addParams(j.params);
    const children: string[] = [];
    for (const m of String(src.sksl).matchAll(/uniform\s+shader\s+(\w+)\s*;/g)) children.push(m[1]);
    const images: Record<string, string> = {};
    if (Array.isArray(src.images)) {
      for (const img of src.images) if (img?.name && (img?.png || img?.file)) images[img.name] = img.png || img.file;
    } else if (src.images && typeof src.images === 'object') {
      for (const [name, file] of Object.entries(src.images)) if (typeof file === 'string') images[name] = file;
    }
    defs.set(name, { id: j.id ?? name, params, paramOrder, sksl: String(src.sksl), children, images });
  } catch { }
}

export async function prefetchSceneEffects(scene: Scene): Promise<void> {
  const foreign = await getForeign();
  const names = new Set<string>();
  for (const layer of flattenLayers(scene)) {
    for (const e of layer.effects) {
      const raw = e.id.startsWith('com.alightcreative');
      const rule = raw ? foreign[e.id] : null;
      const target = rule && rule.to ? String(rule.to) : effShort(e.id);
      names.add(target);
    }
  }
  await Promise.all([...names].map((n) => loadDef(n)));
}

function rawColor(e: Effect, src: string, u: number): number[] | undefined {
  const a = e.props[src];
  if (!a || (!a.value.length && !a.keys.length)) return undefined;
  const v = [0, 1, 2, 3].map((i) => evalAnim(a, i, u, i === 0 ? 1 : 0));
  if (v.some((x) => x > 1.001)) return [v[1] / 255, v[2] / 255, v[3] / 255, Math.max(0, Math.min(1, v[0] / 255))];
  return [v[1], v[2], v[3], Math.max(0, Math.min(1, v[0]))];
}

function rawScalar(e: Effect, src: string, comp: number, u: number): number | undefined {
  const a: Anim | undefined = e.props[src];
  if (!a || (!a.value.length && !a.keys.length)) return undefined;
  return evalAnim(a, comp, u, comp === 0 ? 0 : 0);
}

function mapValues(v: number, values: Record<string, any>): number | undefined {
  const key = String(Math.round(v));
  let hit = values[key];
  if (hit === undefined) hit = values[String(v)];
  if (hit === undefined) hit = values[v > 0.5 ? 'true' : 'false'];
  if (hit === undefined) return undefined;
  if (typeof hit === 'boolean') return hit ? 1 : 0;
  const n = Number(hit);
  return Number.isFinite(n) ? n : undefined;
}

interface Conv {
  to?: string; ignore?: boolean; neutral?: any; scale?: number; offset?: number; min?: number; max?: number;
  values?: Record<string, any>; gate?: string; component?: number; slot?: number; take?: number;
  plus?: string; plusScale?: number; wrap?: number; polar?: boolean; over?: string; overDefault?: string; relative?: boolean;
}

function applyConversion(e: Effect, def: EffectDef, conv: Conv, src: string, defaultComp: number, u: number, out: Map<string, number[]>) {
  if (!conv || conv.ignore) return;
  if (!conv.to) return;
  const targetDef = def.params[conv.to];
  const targetType = targetDef?.type ?? 'float';
  if (conv.gate) {
    const g = rawScalar(e, conv.gate, 0, u);
    if (!(g !== undefined && g > 0.5)) {
      if (conv.neutral !== undefined) out.set(conv.to, parseSetValue(targetDef, conv.neutral));
      return;
    }
  }
  if (targetType === 'color') {
    const c = rawColor(e, src, u);
    if (c) out.set(conv.to, c);
    else if (conv.neutral !== undefined) out.set(conv.to, parseSetValue(targetDef, conv.neutral));
    return;
  }
  if (conv.polar) {
    const comp = conv.component ?? defaultComp;
    const x = rawScalar(e, src, comp, u) ?? 0, y = rawScalar(e, src, comp + 1, u) ?? 0;
    const angle = (Math.atan2(-y, x) * 180 / Math.PI) * (conv.scale ?? 1) + (conv.offset ?? 0);
    const cur = out.get(conv.to)?.slice() ?? defaultValues(targetDef ?? { id: conv.to, type: targetType, default: 0 });
    const slot = conv.slot ?? 0;
    while (cur.length <= slot) cur.push(0);
    cur[slot] = angle;
    out.set(conv.to, cur);
    return;
  }
  const take = conv.take ?? 1;
  const comp = conv.component ?? defaultComp;
  const vals: number[] = [];
  for (let k = 0; k < take; k++) {
    let v = rawScalar(e, src, comp + k, u);
    if (v === undefined) {
      const fallback = conv.neutral ?? targetDef?.default ?? 0;
      v = Number(Array.isArray(fallback) ? fallback[k] ?? 0 : fallback) || 0;
      if (typeof fallback === 'boolean') v = fallback ? 1 : 0;
    }
    if (conv.plus) {
      const p = rawScalar(e, conv.plus, 0, u);
      if (p !== undefined) v += p * (conv.plusScale ?? 1);
    }
    if (conv.values) {
      const mapped = mapValues(v, conv.values);
      if (mapped !== undefined) v = mapped;
    }
    if (conv.scale !== undefined) v *= conv.scale;
    if (conv.offset !== undefined) v += conv.offset;
    if (conv.wrap) v = ((v % conv.wrap) + conv.wrap) % conv.wrap;
    if (conv.min !== undefined) v = Math.max(conv.min, v);
    if (conv.max !== undefined) v = Math.min(conv.max, v);
    vals.push(v);
  }
  const existing = out.get(conv.to);
  const cur = existing ? existing.slice() : defaultValues(targetDef ?? { id: conv.to, type: targetType, default: 0 });
  const wantLen = Math.max(cur.length, targetType === 'point' ? 2 : take);
  while (cur.length < wantLen) cur.push(0);
  if (take >= 2 && conv.slot === undefined) {
    for (let k = 0; k < take; k++) cur[k] = vals[k];
  } else {
    const slot = conv.slot ?? (take === 1 && targetType === 'point' ? 0 : 0);
    for (let k = 0; k < take; k++) cur[slot + k] = vals[k];
  }
  out.set(conv.to, cur);
}

export function resolveEffectParams(e: Effect, u: number, def: EffectDef): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const id of def.paramOrder) out.set(id, defaultValues(def.params[id]));
  const rawAlight = e.id.startsWith('com.alightcreative');
  const rule = rawAlight ? foreignSync[e.id] : null;
  if (rule && rule.set && typeof rule.set === 'object') {
    for (const [k, v] of Object.entries(rule.set)) out.set(k, parseSetValue(def.params[k], v));
  }
  if (rule && rule.params && typeof rule.params === 'object') {
    for (const [src, cv] of Object.entries(rule.params)) {
      if (Array.isArray(cv)) {
        cv.forEach((c, idx) => applyConversion(e, def, c as Conv, src, idx, u, out));
      } else if (cv && typeof cv === 'object') {
        applyConversion(e, def, cv as Conv, src, 0, u, out);
      }
    }
  } else {
    for (const id of def.paramOrder) {
      const pdef = def.params[id];
      if (pdef.type === 'color') {
        const c = rawColor(e, id, u);
        if (c) out.set(id, c);
      } else {
        const a = e.props[id];
        if (!a || (!a.value.length && !a.keys.length)) continue;
        const n = pdef.type === 'point' ? 2 : 1;
        const cur: number[] = [];
        for (let i = 0; i < n; i++) cur.push(evalAnim(a, i, u, i === 0 ? 0 : 0));
        out.set(id, cur);
      }
    }
  }
  if (def.id === 'volumetricclouds') {
    const cov = out.get('coverage')?.[0] ?? 0.55;
    out.set('intensity', [Math.max(0, Math.min(1, 0.25 + 0.5 * cov))]);
    const shadow = out.get('shadowColor'); if (shadow) out.set('color1', shadow);
    const light = out.get('lightColor'); if (light) out.set('color2', light);
    const wind = out.get('wind') ?? [0.25, 0.08];
    out.set('offset', [wind[0] * 200, wind[1] * 200]);
    out.set('scale', out.get('scale') ?? [1]);
    out.set('seed', out.get('seed') ?? [0]);
  }
  return out;
}

function defForEffectTarget(e: Effect): EffectDef {
  const target = targetNameFor(e.id);
  const loaded = getEffectDef(target) ?? getEffectDef(effShort(e.id));
  if (loaded) return loaded;
  const rule = e.id.startsWith('com.alightcreative') ? foreignSync[e.id] : null;
  const params: Record<string, EffectParamDef> = {};
  const order: string[] = [];
  const ensure = (id: string, type: string, def: any) => {
    if (!params[id]) { params[id] = { id, type, default: def }; order.push(id); }
    else if (params[id].type === 'float' && type !== 'float') params[id].type = type;
  };
  if (rule?.params) {
    for (const cv of Object.values(rule.params)) {
      for (const c of (Array.isArray(cv) ? cv : [cv]) as Conv[]) {
        if (!c || !c.to || c.ignore) continue;
        const type = c.take && c.take >= 2 ? 'point' : /color|tint|key/i.test(c.to) ? 'color' : 'float';
        ensure(c.to, type, type === 'color' ? '#ffffffff' : type === 'point' ? [0, 0] : (c.neutral ?? 0));
      }
    }
  }
  if (rule?.set) for (const [k, v] of Object.entries(rule.set)) ensure(k, typeof v === 'string' && v.startsWith('#') ? 'color' : 'float', v);
  return { id: target, params, paramOrder: order, sksl: '', children: [], images: {} };
}

const resolvedParamCache = new WeakMap<Effect, Map<string, Map<string, number[]>>>();

export function resolvedEffectParamsAt(e: Effect, u: number): Map<string, number[]> {
  let perU = resolvedParamCache.get(e);
  if (!perU) { perU = new Map(); resolvedParamCache.set(e, perU); }
  const key = u.toFixed(6);
  const hit = perU.get(key);
  if (hit) return hit;
  const out = resolveEffectParams(e, u, defForEffectTarget(e));
  if (perU.size > 128) perU.clear();
  perU.set(key, out);
  return out;
}

function targetNameForParam(id: string, name: string): string | undefined {
  const rule = id.startsWith('com.alightcreative') ? foreignSync[id] : null;
  if (rule && rule.params) {
    const direct = rule.params[name];
    if (direct) {
      const c = Array.isArray(direct) ? direct[0] : direct;
      if (c && c.to) return String(c.to);
    }
    const names = new Set<string>(Object.keys(rule.set || {}));
    for (const cv of Object.values(rule.params)) for (const c of (Array.isArray(cv) ? cv : [cv]) as Conv[]) if (c && c.to) names.add(String(c.to));
    if (names.has(name)) return name;
    return undefined;
  }
  return name;
}

export function effectParamScalar(e: Effect, name: string, comp: number, u: number, fallback: number): number {
  const target = targetNameForParam(e.id, name);
  if (!target) {
    const a = e.props[name];
    return a && (a.value.length || a.keys.length) ? evalAnim(a, comp, u, fallback) : fallback;
  }
  const vals = resolvedEffectParamsAt(e, u).get(target);
  if (vals && vals.length) {
    const v = comp < vals.length ? vals[comp] : vals[0];
    if (Number.isFinite(v)) return v;
  }
  const raw = e.props[name];
  if (raw && (raw.value.length || raw.keys.length)) return evalAnim(raw, comp, u, fallback);
  return fallback;
}

export function effectParamColor(e: Effect, name: string, u: number): number[] | undefined {
  const target = targetNameForParam(e.id, name);
  if (!target) {
    const a = e.props[name];
    if (!a || (!a.value.length && !a.keys.length)) return undefined;
    const v = [0, 1, 2, 3].map((i) => evalAnim(a, i, u, i === 0 ? 1 : 0));
    return v.some((x) => x > 1.001) ? [v[1] / 255, v[2] / 255, v[3] / 255, v[0] / 255] : [v[1], v[2], v[3], Math.max(0, Math.min(1, v[0]))];
  }
  const def = defForEffectTarget(e);
  const vals = resolvedEffectParamsAt(e, u).get(target);
  if (vals && vals.length >= 3 && (def.params[target]?.type === 'color' || /color|tint|^key$|keycolor/i.test(target) || vals.length >= 4)) {
    return [vals[0], vals[1], vals[2], vals[3]];
  }
  return undefined;
}

export function effectSupported(id: string): boolean {
  const short = effShort(id);
  if (NATIVE_EFFECT_NAMES.has(short)) return true;
  const target = targetNameFor(id);
  if (NATIVE_EFFECT_NAMES.has(target)) return true;
  return usesGenericSkSL({ id, hidden: false, props: {} });
}

export function usesGenericSkSL(e: Effect): boolean {
  const short = effShort(e.id);
  if (NATIVE_EFFECT_NAMES.has(short) && !SKSL_PREFERRED_NAMES.has(short)) return false;
  const target = targetNameFor(e.id);
  const def = defs.get(target) ?? defs.get(short) ?? getEffectDef(target) ?? getEffectDef(short);
  return !!(def && def.sksl && def.children.every((c) => SUPPORTED_SKSL_CHILDREN.includes(c) || !!def.images[c]));
}

export function sceneUnsupportedEffects(scene: Scene): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const l of flattenLayers(scene)) {
    for (const e of l.effects) {
      if (e.hidden || effectSupported(e.id)) continue;
      const n = effShort(e.id);
      counts.set(n, (counts.get(n) ?? 0) + 1);
    }
  }
  return Array.from(counts, ([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
}
