import { parseEasing, ease, type EasingSpec } from './easing';

export interface Keyframe { t: number; v: number[]; e: EasingSpec }
export interface Anim { value: number[]; keys: Keyframe[]; loop: number; loopPause: number; links?: ValueLinkSpec[]; linkEval?: (component: number, t: number) => number | undefined }
export interface Effect { id: string; hidden: boolean; applyToChildren?: boolean; props: Record<string, Anim> }
export interface TextSpec {
  content: string; size: number; font: string; weight: number; align: string; wrapWidth: number; lineSpacing: number; letterSpacing: number; italic: boolean;
  family: string; source: 'google' | 'imported' | 'system'; fontFile: string; locale: string; variation: string;
}

export interface KnotSpec { p: Anim; in: Anim; out: Anim }
export interface ContourSpec { d?: string; knots?: KnotSpec[]; closed: boolean; exclude: boolean }
export interface OutlineSpec { contours: ContourSpec[]; evenOdd: boolean }
export interface FreehandStrokeSpec {
  color: [number, number, number, number];
  width: number; hardness: number; tool: 'pen' | 'brush' | 'fill' | 'eraser'; fillArea: boolean;
  points: { x: number; y: number; p: number }[]; flow: number; fade: number; minSize: number; curve: number;
}
export interface StrokeSpec { color: Anim; size: Anim; endSize: number; direction: string; enabled: boolean; cap: string; join: string }
export interface EdgeSpec { kind: 'border' | 'shadow'; direction: string; enabled: boolean; color: Anim; size: Anim; opacity: Anim; hardness: Anim; offset: Anim }
export interface GradientSpec { type: string; startColor: string; endColor: string; start: [number, number]; end: [number, number] }
export interface ValueLinkSpec { layer: string; component: number; sourceComponent: number; effect: number; kind: string; property: string; multiply: number; add: number; delay: number; fallback: number }
export interface CameraSpec {
  orthographic: boolean;
  fov: Anim;
  focusBlur: boolean; focusStrength: Anim; focusDepth: Anim; focusDistance: Anim;
  fog: boolean; fogColor: Anim; fogNear: Anim; fogFar: Anim;
}

export interface Layer {
  id: string;
  idNum: number;
  noiseId: number;
  tag: string;
  label: string;
  parent: string | null;
  pathLayer: string | null;
  clippingMask: boolean;
  ignoreCamera: boolean;
  borders: EdgeSpec[];
  shadow: EdgeSpec | null;
  gradient: GradientSpec | null;
  retime: string;
  retimeIn: number;
  retimeOut: number;
  retimeLength: number;
  frameAnim: Anim;
  speedMap: Anim;
  camera: CameraSpec | null;
  lightType: string;
  modelSrc: string;
  modelPose: string;
  modelMaterials: { index: number; picture: string; tint: string }[];
  start: number;
  end: number;
  hidden: boolean;
  blending: string;
  fillType: string;
  fillImage: string;
  fillVideo: string;
  mediaFillMode: string;
  shape: string;
  text: TextSpec | null;
  transform: {
    location: Anim; scale: Anim; rotation: Anim; opacity: Anim;
    pivot: Anim; skew: Anim; anchor: Anim; tilt: Anim;
  };
  props: Record<string, Anim>;
  fillColor: Anim;
  outline: OutlineSpec | null;
  stroke: StrokeSpec | null;
  drawingStrokes: FreehandStrokeSpec[];
  paintStrokes: FreehandStrokeSpec[];
  mediaCrop: [number, number, number, number] | null;
  effects: Effect[];
  speed: number;
  inTime: number;
  audioSrc?: string;
  audioOut?: number;
  gain?: Anim;
  innerScene?: Scene;
}

export interface MediaDecl { uri: string; filename: string; type: string; size: number; width: number; height: number }
export interface Scene {
  title: string;
  width: number;
  height: number;
  totalTime: number;
  fps: number;
  bgcolor: string;
  am: string;
  layers: Layer[];
  media: MediaDecl[];
  bookmarks: number[];
  depthOrder: boolean;
}

const EMPTY_ANIM: Anim = { value: [], keys: [], loop: 0, loopPause: 0 };

export function utf8ByteToUtf16(content: string): Int32Array {
  const out: number[] = [];
  for (let pos = 0; pos < content.length;) {
    const cp = content.codePointAt(pos)!;
    const bLen = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
    for (let b = 0; b < bLen; b++) out.push(pos);
    pos += cp > 0xffff ? 2 : 1;
  }
  out.push(content.length);
  return Int32Array.from(out);
}

export function parseValue(s: string | null | undefined): number[] {
  if (!s) return [];
  const t = s.trim();
  if (t === 'true') return [1];
  if (t === 'false') return [0];
  if (t.startsWith('#')) {
    const n = parseInt(t.slice(1), 16);
    if (!Number.isFinite(n)) return [];
    return [((n >>> 24) & 255) / 255, ((n >>> 16) & 255) / 255, ((n >>> 8) & 255) / 255, (n & 255) / 255];
  }
  const out: number[] = [];
  const re = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(t))) out.push(parseFloat(m[0]));
  return out;
}

function directChildren(el: Element, tag: string): Element[] {
  const out: Element[] = [];
  for (const c of Array.from(el.children)) if (c.tagName === tag) out.push(c);
  return out;
}

export function parseAnim(el: Element | null | undefined): Anim {
  if (!el) return EMPTY_ANIM;
  const value = parseValue(el.getAttribute('value'));
  const keys: Keyframe[] = [];
  for (const k of directChildren(el, 'kf')) {
    const t = parseFloat(k.getAttribute('t') ?? '0');
    if (!Number.isFinite(t)) continue;
    keys.push({ t, v: parseValue(k.getAttribute('v')), e: parseEasing(k.getAttribute('e')) });
  }
  keys.sort((a, b) => a.t - b.t);
  const loopAttr = el.getAttribute('loop');
  const loop = loopAttr === 'pingpong' ? 2 : loopAttr === 'repeat' ? 1 : 0;
  const lp = parseFloat(el.getAttribute('loopPause') ?? '0');
  const links: ValueLinkSpec[] = [];
  for (const v of directChildren(el, 'valueLink')) {
    if (links.length >= 3) break;
    links.push({
      layer: v.getAttribute('layer') ?? '',
      component: Math.max(0, Math.min(2, Math.round(numberAttr(v, 'component', 0)))),
      sourceComponent: Math.max(0, Math.min(2, Math.round(numberAttr(v, 'sourceComponent', 0)))),
      effect: Math.round(numberAttr(v, 'effect', -1)),
      kind: v.getAttribute('kind') ?? 'transform',
      property: v.getAttribute('property') ?? '',
      multiply: numberAttr(v, 'multiply', 1),
      add: numberAttr(v, 'add', 0),
      delay: numberAttr(v, 'delay', 0),
      fallback: numberAttr(v, 'fallback', 0),
    });
  }
  return { value, keys, loop, loopPause: Number.isFinite(lp) ? Math.min(0.95, Math.max(0, lp)) : 0, ...(links.length ? { links } : {}) };
}

export function evalAnim(a: Anim | undefined | null, i: number, t: number, fallback: number): number {
  if (!a) return fallback;
  if (a.linkEval) {
    const linked = a.linkEval(i, t);
    if (linked !== undefined && Number.isFinite(linked)) return linked;
  }
  if (!a.keys.length) return i < a.value.length ? a.value[i] : fallback;
  const keys = a.keys;
  const at = (k: Keyframe) => (i < k.v.length ? k.v[i] : fallback);
  if (!Number.isFinite(t)) return at(keys[0]);
  if (a.loop && keys.length > 1) {
    const start = keys[0].t, end = keys[keys.length - 1].t, span = end - start;
    if (span > 1e-6 && t >= start) {
      if (a.loop === 2) {
        const cycle = 2 * span + a.loopPause;
        let ph = ((t - start) % cycle + cycle) % cycle;
        if (ph < span) t = start + ph;
        else if (ph < span + a.loopPause) t = end;
        else t = start + (2 * span + a.loopPause - ph);
      } else {
        const cycle = span + a.loopPause;
        let ph = ((t - start) % cycle + cycle) % cycle;
        t = ph < span ? start + ph : end;
      }
    }
  }
  if (t <= keys[0].t) return at(keys[0]);
  if (t >= keys[keys.length - 1].t) return at(keys[keys.length - 1]);
  let lo = 0, hi = keys.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (keys[mid].t <= t) lo = mid; else hi = mid;
  }
  const a0 = keys[lo], b = keys[hi];
  const u = b.t > a0.t ? ease(b.e, (t - a0.t) / (b.t - a0.t)) : 0;
  return at(a0) + (at(b) - at(a0)) * u;
}

function numberAttr(el: Element, name: string, fallback: number): number {
  const v = parseFloat(el.getAttribute(name) ?? '');
  return Number.isFinite(v) ? v : fallback;
}

function parseTransform(el: Element | null): Layer['transform'] {
  const get = (name: string) => (el ? el.querySelector(`:scope > ${name}`) : null);
  return {
    location: parseAnim(get('location')),
    scale: parseAnim(get('scale')),
    rotation: parseAnim(get('rotation')),
    opacity: parseAnim(get('opacity')),
    pivot: parseAnim(get('pivot')),
    skew: parseAnim(get('skew')),
    anchor: parseAnim(get('anchor')),
    tilt: parseAnim(get('tilt')),
  };
}

function parseText(el: Element): TextSpec | null {
  const contentEl = el.querySelector(':scope > content');
  const content = contentEl ? (contentEl.textContent ?? '') : '';
  const fontRaw = el.getAttribute('font') ?? '';
  let family = 'sans-serif';
  let weight = 400;
  let cleanName = '';
  let source: 'google' | 'imported' | 'system' = 'system';
  let fontFile = '';
  try {
    const q = fontRaw.includes('?') ? new URLSearchParams(fontRaw.slice(fontRaw.indexOf('?') + 1)) : null;
    const name = q?.get('name');
    const w = Number(q?.get('weight') ?? 400);
    if (Number.isFinite(w)) weight = w;
    if (/^googlefonts/i.test(fontRaw)) source = 'google';
    else if (/^imported/i.test(fontRaw)) source = 'imported';
    if (name) {
      fontFile = name;
      cleanName = name.replace(/["\\]/g, '');
      family = `"${cleanName}", sans-serif`;
      if (/script|vibes|cursive|pacifico|lobster|dancing/i.test(name)) family = `"${cleanName}", cursive`;
    }
  } catch { }
  if (!fontRaw.includes('?')) {
    const parts = fontRaw.split(',');
    if (parts[0] && !parts[0].includes('googlefonts')) {
      cleanName = parts[0].replace(/["\\]/g, '').trim();
      family = `"${cleanName}", sans-serif`;
    }
  }
  return {
    content,
    // Alight/AM text size is stored at 1/3 scale relative to the rendered glyphs.
    size: numberAttr(el, 'size', 18) * 3,
    font: family,
    weight,
    align: el.getAttribute('align') ?? 'left',
    wrapWidth: numberAttr(el, 'wrapWidth', 512),
    lineSpacing: numberAttr(el, '_lineSpacing', 1),
    letterSpacing: numberAttr(el, '_letterSpacing', 0),
    italic: /italic=1|italic=true/.test(fontRaw) || el.getAttribute('_fontItalic') === 'true',
    family: cleanName || 'sans-serif',
    source,
    fontFile,
    locale: el.getAttribute('_locale') || '',
    variation: el.getAttribute('_fontVariation') || '',
  };
}

const LAYER_TAGS = new Set(['shape', 'text', 'nullobj', 'audio', 'embedScene', 'group', 'drawing', 'camera', 'model', 'light']);

export function parseScene(xmlText: string): Scene {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('Invalid project XML');
  const root = doc.documentElement;
  if (root.tagName !== 'scene') throw new Error(`Expected <scene>, got <${root.tagName}>`);
  return parseSceneElement(root, true);
}

function parseFreehandList(holder: Element | null): FreehandStrokeSpec[] {
  if (!holder) return [];
  const alight = holder.getAttribute('strokeLook') === 'alight';
  const out: FreehandStrokeSpec[] = [];
  for (const n of directChildren(holder, 'stroke')) {
    const colRaw = n.getAttribute('color') || '#ff0000ff';
    const hex = parseInt(colRaw.replace('#', ''), 16);
    const color: [number, number, number, number] = colRaw.startsWith('#') && colRaw.length === 9
      ? [((hex >>> 16) & 255) / 255, ((hex >>> 8) & 255) / 255, (hex & 255) / 255, ((hex >>> 24) & 255) / 255]
      : [1, 0, 0, 1];
    const tRaw = (n.getAttribute('type') || 'pen').toLowerCase();
    const tool = tRaw === 'brush' ? 'brush' : tRaw === 'fill' ? 'fill' : tRaw === 'eraser' ? 'eraser' : 'pen';
    let width = numberAttr(n, 'width', 5) * (alight && (tool === 'brush' || tool === 'pen') ? 0.888 : 1);
    if (!Number.isFinite(width) || width <= 0) width = 5;
    const points: { x: number; y: number; p: number }[] = [];
    for (const chunk of (n.getAttribute('points') || '').split(';')) {
      const nums = chunk.split(',').map((v) => parseFloat(v.trim()));
      if (nums.length >= 3 && Number.isFinite(nums[0]) && Number.isFinite(nums[1])) points.push({ x: nums[0], y: nums[1], p: Number.isFinite(nums[2]) ? Math.max(0, nums[2]) : 1 });
    }
    out.push({
      color, width, hardness: Math.max(0, Math.min(1, numberAttr(n, 'hardness', 1))), tool,
      fillArea: n.getAttribute('fill') === 'true', points,
      flow: Math.max(0, Math.min(1, numberAttr(n, 'flow', 1))),
      fade: Math.max(0, Math.min(1, numberAttr(n, 'fade', 0))),
      minSize: Math.max(0, Math.min(1, numberAttr(n, 'minSize', 0))),
      curve: Math.max(0.1, Math.min(5, numberAttr(n, 'curve', 1))),
    });
  }
  return out;
}

function parseOutline(el: Element): OutlineSpec | null {
  const d = el.getAttribute('d');
  const evenOdd = el.getAttribute('fillRule') === 'evenodd';
  const contours: ContourSpec[] = [];
  const readKnots = (node: Element): KnotSpec[] => {
    const knots: KnotSpec[] = [];
    for (const k of directChildren(node, 'knot')) {
      const p = parseAnim(k.querySelector(':scope > p'));
      const i = parseAnim(k.querySelector(':scope > in'));
      const o = parseAnim(k.querySelector(':scope > out'));
      if (p.value.length || p.keys.length) knots.push({ p, in: i, out: o });
    }
    return knots;
  };
  if (d) contours.push({ d, closed: el.getAttribute('closed') === 'true' || /z\s*$/i.test(d), exclude: false });
  const knots = readKnots(el);
  if (knots.length) contours.push({ knots, closed: el.getAttribute('closed') === 'true', exclude: false });
  for (const c of directChildren(el, 'contour')) {
    const cd = c.getAttribute('d');
    const ck = readKnots(c);
    if (cd) contours.push({ d: cd, closed: c.getAttribute('closed') === 'true' || /z\s*$/i.test(cd), exclude: c.getAttribute('exclude') === 'true' });
    else if (ck.length) contours.push({ knots: ck, closed: c.getAttribute('closed') === 'true', exclude: c.getAttribute('exclude') === 'true' });
  }
  return contours.length ? { contours, evenOdd } : null;
}

function parseStroke(el: Element): StrokeSpec | null {
  return {
    color: parseAnim(el.querySelector(':scope > color')),
    size: parseAnim(el.querySelector(':scope > size')),
    endSize: numberAttr(el, 'end-size', 1),
    direction: el.getAttribute('direction') ?? 'centered',
    enabled: el.getAttribute('enabled') !== 'false',
    cap: el.getAttribute('cap') ?? 'round',
    join: el.getAttribute('join') ?? 'bevel',
  };
}

function parseEdge(el: Element, kind: 'border' | 'shadow'): EdgeSpec | null {
  const dir = el.getAttribute('direction') ?? '';
  if (kind === 'shadow' && dir && dir !== 'outside') return null;
  return {
    kind,
    direction: dir || (kind === 'border' ? 'inside' : 'outside'),
    enabled: el.getAttribute('enabled') !== 'false',
    color: parseAnim(el.querySelector(':scope > color')),
    size: parseAnim(el.querySelector(':scope > size')),
    opacity: parseAnim(el.querySelector(':scope > opacity')),
    hardness: parseAnim(el.querySelector(':scope > hardness')),
    offset: parseAnim(el.querySelector(':scope > offset')),
  };
}

function parseGradient(el: Element | null): GradientSpec | null {
  if (!el) return null;
  const point = (k: string, dx: number, dy: number): [number, number] => {
    const parts = (el.getAttribute(k) ?? '').split(',').map((v) => parseFloat(v));
    return [Number.isFinite(parts[0]) ? parts[0] : dx, Number.isFinite(parts[1]) ? parts[1] : dy];
  };
  return {
    type: el.getAttribute('type') || 'linear',
    startColor: el.getAttribute('startColor') || '#ffffffff',
    endColor: el.getAttribute('endColor') || '#ffff0000',
    start: point('start', 0, 0),
    end: point('end', 1, 1),
  };
}

function parseCamera(el: Element): CameraSpec {
  const on = (node: Element | null) => !!node && node.getAttribute('enabled') !== 'false';
  const focus = el.querySelector(':scope > focus-blur');
  const fog = el.querySelector(':scope > fog');
  return {
    orthographic: el.getAttribute('type') === 'orthographic',
    fov: parseAnim(el.querySelector(':scope > fov')),
    focusBlur: on(focus),
    focusStrength: parseAnim(focus?.querySelector(':scope > strength')),
    focusDepth: parseAnim(focus?.querySelector(':scope > depth-of-field')),
    focusDistance: parseAnim(focus?.querySelector(':scope > distance')),
    fog: on(fog),
    fogColor: parseAnim(fog?.querySelector(':scope > color')),
    fogNear: parseAnim(fog?.querySelector(':scope > near-z')),
    fogFar: parseAnim(fog?.querySelector(':scope > far-z')),
  };
}

function innerSceneNode(el: Element): Element | null { return el.querySelector(':scope > scene'); }
function innerRetime(el: Element, name: string): string { return innerSceneNode(el)?.getAttribute(name) ?? el.getAttribute(name) ?? 'off'; }
function innerNumber(el: Element, name: string, fallback: number): number { const n = Number(innerSceneNode(el)?.getAttribute(name) ?? el.getAttribute(name)); return Number.isFinite(n) && n !== 0 ? n : fallback; }

function parseSceneElement(root: Element, topLevel: boolean): Scene {
  const scene: Scene = {
    title: root.getAttribute('title') || 'Untitled',
    width: Math.max(1, numberAttr(root, 'width', 1080)),
    height: Math.max(1, numberAttr(root, 'height', 1080)),
    totalTime: Math.max(0, numberAttr(root, 'totalTime', 0)),
    fps: Math.max(1, numberAttr(root, 'fps', 30)),
    bgcolor: root.getAttribute('bgcolor') || (topLevel ? '#ff000000' : '#00000000'),
    am: root.getAttribute('am') || '',
    layers: [],
    media: [],
    bookmarks: [],
    depthOrder: root.getAttribute('depthOrder') === 'true',
  };
  for (const el of Array.from(root.children)) {
    if (el.tagName === 'media') {
      scene.media.push({
        uri: el.getAttribute('uri') ?? '',
        filename: el.getAttribute('filename') ?? el.getAttribute('title') ?? '',
        type: el.getAttribute('type') ?? '',
        size: numberAttr(el, 'size', 0),
        width: numberAttr(el, 'width', 0),
        height: numberAttr(el, 'height', 0),
      });
      continue;
    }
    if (el.tagName === 'bookmark') {
      scene.bookmarks.push(numberAttr(el, 't', 0));
      continue;
    }
    if (!LAYER_TAGS.has(el.tagName)) continue;
    const props: Record<string, Anim> = {};
    const effects: Effect[] = [];
    for (const c of Array.from(el.children)) {
      if (c.tagName === 'property') {
        const n = c.getAttribute('name');
        if (n) props[n] = parseAnim(c);
      } else if (c.tagName === 'effect') {
        const eprops: Record<string, Anim> = {};
        for (const p of directChildren(c, 'property')) {
          const n = p.getAttribute('name');
          if (n) eprops[n] = parseAnim(p);
        }
        effects.push({ id: c.getAttribute('id') ?? '', hidden: c.getAttribute('hidden') === 'true', applyToChildren: c.getAttribute('applyToChildren') === 'true', props: eprops });
      }
    }
    const start = numberAttr(el, 'startTime', 0);
    const end = Math.max(start, numberAttr(el, 'endTime', start));
    const layer: Layer = {
      id: el.getAttribute('id') ?? '',
      idNum: Number(el.getAttribute('id') ?? 0) || 0,
      noiseId: Number(el.getAttribute('noiseId') ?? 0) || 0,
      tag: el.tagName,
      label: el.getAttribute('label') || el.getAttribute('id') || el.tagName,
      parent: el.getAttribute('parent'),
      pathLayer: el.getAttribute('pathLayer'),
      clippingMask: el.getAttribute('clippingMask') === 'true',
      ignoreCamera: el.getAttribute('ignoreCamera') === 'true',
      borders: directChildren(el, 'border').map((b) => parseEdge(b, 'border')).filter((b): b is EdgeSpec => !!b),
      shadow: (() => { const sh = el.querySelector(':scope > shadow'); return sh ? parseEdge(sh, 'shadow') : null; })(),
      gradient: parseGradient(el.querySelector(':scope > gradient')),
      retime: innerRetime(el, 'retime'),
      retimeIn: innerNumber(el, 'retimeIn', 0),
      retimeOut: innerNumber(el, 'retimeOut', 0),
      retimeLength: innerNumber(el, 'retimeLength', -1),
      frameAnim: parseAnim(el.querySelector(':scope > frame')),
      speedMap: parseAnim(el.querySelector(':scope > speedMap')),
      camera: el.tagName === 'camera' ? parseCamera(el) : null,
      lightType: el.tagName === 'light' ? (el.getAttribute('type') || 'directional') : '',
      modelSrc: el.tagName === 'model' ? (el.getAttribute('src') ?? '') : '',
      modelPose: el.getAttribute('pose') ?? '',
      modelMaterials: directChildren(el, 'material').map((m) => ({ index: Number(m.getAttribute('index') ?? 0) || 0, picture: m.getAttribute('picture') ?? '', tint: m.getAttribute('tint') ?? '' })),
      start,
      end,
      hidden: el.getAttribute('hidden') === 'true',
      blending: el.getAttribute('blending') ?? '',
      fillType: el.getAttribute('fillType') ?? '',
      fillImage: el.getAttribute('fillImage') ?? '',
      fillVideo: el.getAttribute('fillVideo') ?? '',
      mediaFillMode: el.getAttribute('mediaFillMode') ?? 'fill',
      shape: el.getAttribute('s') ?? '',
      text: el.tagName === 'text' ? parseText(el) : null,
      transform: parseTransform(el.querySelector(':scope > transform')),
      props,
      fillColor: parseAnim(el.querySelector(':scope > fillColor')),
      outline: el.querySelector(':scope > path') ? parseOutline(el.querySelector(':scope > path')!) : null,
      stroke: el.querySelector(':scope > path-stroke') ? parseStroke(el.querySelector(':scope > path-stroke')!) : null,
      drawingStrokes: parseFreehandList(el),
      paintStrokes: parseFreehandList(el.querySelector(':scope > paint')),
      mediaCrop: (() => { const m = parseValue(el.getAttribute('mediaCrop')); return m.length === 4 ? [m[0], m[1], m[2], m[3]] as [number, number, number, number] : null; })(),
      effects,
      speed: numberAttr(el, 'speed', 1),
      inTime: numberAttr(el, 'inTime', 0),
      audioSrc: el.tagName === 'audio' ? (el.getAttribute('src') ?? '') : '',
      audioOut: numberAttr(el, 'outTime', 0),
      gain: parseAnim(el.querySelector(':scope > gain') ?? el.querySelector(':scope > volume')),
    };
    const inner = el.querySelector(':scope > scene');
    if (el.tagName === 'embedScene' && inner) layer.innerScene = parseSceneElement(inner, false);
    scene.layers.push(layer);
  }
  inheritSharedEffects(scene.layers);
  bindValueLinks(scene.layers);
  return scene;
}

function inheritSharedEffects(layers: Layer[]) {
  const byId = new Map<string, Layer>();
  for (const l of layers) byId.set(l.id, l);
  const isMotionOrRepeat = (id: string): boolean => /(?:shake|swing|oscillate|pulsate|pulseopacity|pulsesize|spin|stretch|scaleassist|randomdisplace|jitter|echo|timequant|movealongpath|repeat)/i.test(id);
  for (const l of layers) {
    let up = l.parent, depth = 0;
    const seen = new Set<string>([l.id]);
    const additions: Effect[] = [];
    while (up && depth < 16) {
      if (seen.has(up)) break;
      seen.add(up);
      const p = byId.get(up);
      if (!p) break;
      for (const e of p.effects) {
        if (!e.hidden && e.applyToChildren && !isMotionOrRepeat(e.id) && !additions.some((a) => a.id === e.id)) additions.push(e);
      }
      up = p.parent;
      depth++;
    }
    if (additions.length) l.effects = [...l.effects, ...additions];
  }
}

function bindValueLinks(layers: Layer[]) {
  const byId = new Map<string, Layer>();
  for (const l of layers) byId.set(l.id, l);
  const anims: { a: Anim; owner: Layer }[] = [];
  const visit = (l: Layer) => {
    for (const a of Object.values(l.transform)) anims.push({ a, owner: l });
    for (const a of Object.values(l.props)) anims.push({ a, owner: l });
    for (const e of l.effects) for (const a of Object.values(e.props)) anims.push({ a, owner: l });
    for (const ed of l.borders) for (const a of [ed.color, ed.size, ed.opacity, ed.hardness, ed.offset]) anims.push({ a, owner: l });
    if (l.shadow) for (const a of [l.shadow.color, l.shadow.size, l.shadow.opacity, l.shadow.hardness, l.shadow.offset]) anims.push({ a, owner: l });
  };
  layers.forEach(visit);
  const getPropAnim = (source: Layer, kind: string, property: string, effectIdx: number): Anim | undefined => {
    if (kind === 'effect') {
      const eff = source.effects[effectIdx];
      return eff?.props[property];
    }
    const map: Record<string, keyof Layer['transform']> = { location: 'location', scale: 'scale', rotation: 'rotation', opacity: 'opacity', pivot: 'pivot', tilt: 'tilt', skew: 'skew' };
    const key = map[property];
    return key ? source.transform[key] : undefined;
  };
  const baseEval = (a: Anim, comp: number, t: number, fallback: number): number => {
    const saved = a.linkEval;
    a.linkEval = undefined;
    try { return evalAnim(a, comp, t, fallback); } finally { a.linkEval = saved; }
  };
  for (const { a, owner } of anims) {
    if (!a.links || !a.links.length) continue;
    const links = a.links.slice();
    const stack: string[] = [];
    a.linkEval = (comp: number, t: number): number | undefined => {
      const link = links.find((lk) => lk.component === comp);
      if (!link) return undefined;
      const tag = `${link.layer}:${link.component}:${link.property}:${link.effect}`;
      if (stack.includes(tag) || stack.length > 32) return undefined;
      const source = byId.get(String(link.layer));
      if (!source) return undefined;
      const from = getPropAnim(source, link.kind, link.property, link.effect);
      if (!from) return undefined;
      stack.push(tag);
      try {
        const time = owner.start + t * Math.max(0, owner.end - owner.start) - link.delay * 1000;
        const su = source.end > source.start ? Math.max(0, Math.min(1, (time - source.start) / (source.end - source.start))) : 0;
        const fallback = link.property === 'scale' || link.property === 'opacity' ? 1 : link.fallback;
        let v = baseEval(from, link.sourceComponent, su, fallback);
        // Parented transform values use effective parent-composed location/scale/rotation.
        if (link.kind === 'transform' && (link.property === 'location' || link.property === 'scale' || link.property === 'rotation')) {
          let lx = baseEval(from, 0, su, link.property === 'scale' ? 1 : link.fallback);
          let ly = baseEval(from, 1, su, link.property === 'scale' ? 1 : link.fallback);
          let rot = baseEval(from, 0, su, 0);
          let sx = link.property === 'scale' ? lx : 1, sy = link.property === 'scale' ? ly : 1;
          let wx = lx, wy = ly, wrot = rot;
          let up = source.parent, depth = 0;
          const visited = new Set<string>([source.id]);
          while (up && !visited.has(up) && depth < 16) {
            visited.add(up);
            const p = byId.get(up);
            if (!p) break;
            const pu = p.end > p.start ? (time - p.start) / (p.end - p.start) : 0;
            const px = baseEval(p.transform.location, 0, pu, 0), py = baseEval(p.transform.location, 1, pu, 0);
            const pr = baseEval(p.transform.rotation, 0, pu, 0) * Math.PI / 180;
            const psx = baseEval(p.transform.scale, 0, pu, 1), psy = baseEval(p.transform.scale, 1, pu, psx);
            const nx = wx * psx, ny = wy * psy;
            wx = px + Math.cos(pr) * nx - Math.sin(pr) * ny;
            wy = py + Math.sin(pr) * nx + Math.cos(pr) * ny;
            if (link.property === 'rotation') wrot += pr * 180 / Math.PI;
            sx *= psx; sy *= psy;
            up = p.parent; depth++;
          }
          if (link.property === 'location') v = link.sourceComponent === 1 ? wy : link.sourceComponent === 2 ? baseEval(from, 2, su, 0) : wx;
          else if (link.property === 'scale') v = link.sourceComponent === 1 ? sy : sx;
          else v = -wrot;
        }
        const out = v * link.multiply + link.add;
        return Number.isFinite(out) ? out : undefined;
      } finally {
        stack.pop();
      }
    };
  }
}

const KNOWN_EFFECTS = new Set([
  'com.alightcreative.effects.exposure',
  'com.alightcreative.effects.brightnesscontrast',
  'com.alightcreative.effects.brightcont',
  'com.alightcreative.effects.brightcont2',
  'com.alightcreative.effects.huesaturation',
  'com.alightcreative.effects.hueshift',
  'com.alightcreative.effects.hsl',
  'com.alightcreative.effects.blur',
  'com.alightcreative.effects.gaussianblur',
  'com.alightcreative.effects.boxblur',
  'com.alightcreative.effects.boxblur2',
  'com.alightcreative.effects.boxblur3',
  'com.alightcreative.effects.fastboxblur',
  'com.alightcreative.effects.lensblur',
  'com.alightcreative.effects.lensblur2',
  'com.alightcreative.effects.lensblurobs',
  'com.alightcreative.gradientoverlay2',
  'com.alightcreative.gradientoverlay',
  'com.alightcreative.effects.gradientoverlay2',
  'com.alightcreative.effects.gradientoverlay',
  'com.alightcreative.effects.fade',
  'com.alightcreative.effects.opacity',
  'com.alightcreative.effects.satvib',
  'com.alightcreative.effects.invert',
  'com.alightcreative.effects.grayscale',
  'com.alightcreative.effects.desaturate',
  'com.alightcreative.effects.sepia',
  'com.alightcreative.effects.colortemperature',
  'com.alightcreative.effects.temperature',
  'com.alightcreative.effects.colorize',
  'com.alightcreative.effects.colortint',
  'com.alightcreative.effects.tint',
  'com.alightcreative.effects.threshold',
  'com.alightcreative.effects.posterize',
  'com.alightcreative.effects.dropshadow',
  'com.alightcreative.effects.shadow',
  'com.alightcreative.effects.dropshadow.custom',
  'com.alightcreative.effects.outline',
  'com.alightcreative.effects.glow',
  'com.alightcreative.effects.softglow',
  'com.alightcreative.effects.lightglow',
  'com.alightcreative.effects.deepglow',
  'com.alightcreative.effects.darkglow',
  'com.alightcreative.effects.vignette',
  'com.alightcreative.effects.chromakey',
  'com.alightcreative.effects.chromakey-adv',
  'com.alightcreative.effects.lumakey',
  'com.alightcreative.effects.lumakey2',
  'com.alightcreative.effects.lumakey3',
  'com.alightcreative.effects.motionblur4',
  'com.alightcreative.effects.motionblur3',
  'com.alightcreative.effects.motionblur2',
  'com.alightcreative.effects.motionblur',
  'com.alightcreative.effects.shake2',
  'com.alightcreative.effects.shake',
  'com.alightcreative.effects.swing2',
  'com.alightcreative.effects.swing',
  'com.alightcreative.effects.oscillate3',
  'com.alightcreative.effects.oscillate2',
  'com.alightcreative.effects.oscillate',
  'com.alightcreative.effects.timequant',
  'com.alightcreative.effects.wipe2',
  'com.alightcreative.effects.wipe',
  'com.alightcreative.effects.drawing.progress',
  'com.alightcreative.effects.tile',
  'com.alightcreative.effects.tiles',
  'com.alightcreative.effects.texttransform',
  'com.alightcreative.effects.textspacing',
  'com.alightcreative.effects.randomdisplace',
  'com.alightcreative.effects.randomjitter',
  'com.alightcreative.effects.jitter',
  'com.alightcreative.effects.pulsate2',
  'com.alightcreative.effects.pulsate',
  'com.alightcreative.effects.pulseopacity',
  'com.alightcreative.effects.pulseopacity2',
  'com.alightcreative.effects.spin',
  'com.alightcreative.effects.stretch',
  'com.alightcreative.effects.stretch2',
  'com.alightcreative.effects.scaleassist',
  'com.alightcreative.effects.echo',
  'com.alightcreative.effects.repeat.echokf',
  'com.alightcreative.effects.repeat',
  'com.alightcreative.effects.repeat.line',
  'com.alightcreative.effects.repeat.grid',
  'com.alightcreative.effects.repeat.radial',
  'com.alightcreative.effects.repeat.scatter',
  'com.alightcreative.effects.flip',
  'com.alightcreative.effects.flip2',
  'com.alightcreative.effects.flip3',
  'com.alightcreative.effects.blink',
  'com.alightcreative.effects.blink2',
  'com.alightcreative.effects.flicker',
  'com.alightcreative.effects.flicker2',
  'com.alightcreative.effects.pixelate',
  'com.alightcreative.effects.pixelate2',
  'com.alightcreative.effects.mosaic',
  'com.alightcreative.effects.spinblur',
  'com.alightcreative.effects.spinblur2',
  'com.alightcreative.effects.zoomblur',
  'com.alightcreative.effects.zoomblur2',
  'com.alightcreative.effects.zoomblur3',
  'com.alightcreative.effects.textprogress',
  'com.alightcreative.effects.counter',
  'com.alightcreative.effects.lumakey',
]);

export function effectShortName(id: string): string {
  const cut = id.lastIndexOf('.');
  return cut >= 0 ? id.slice(cut + 1) : id;
}

export function flattenLayers(scene: Scene, out: Layer[] = []): Layer[] {
  for (const l of scene.layers) {
    out.push(l);
    if (l.innerScene) flattenLayers(l.innerScene, out);
  }
  return out;
}

export function unsupportedEffects(scene: Scene): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const l of flattenLayers(scene)) {
    for (const e of l.effects) {
      if (e.hidden || KNOWN_EFFECTS.has(e.id)) continue;
      const n = effectShortName(e.id);
      counts.set(n, (counts.get(n) ?? 0) + 1);
    }
  }
  return Array.from(counts, ([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
}
