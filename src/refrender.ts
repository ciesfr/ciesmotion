import { initEasing, ease, parseEasing, type EasingSpec } from './easing';

type Mat = [number, number, number, number, number, number];
interface Key { t: number; v: number[]; e: EasingSpec; }
interface RAnim { value: number[]; keys: Key[]; loop: number; loopPause: number; lead?: number[]; }
interface REffect { id: string; props: Record<string, RAnim>; }
interface RLayer {
  id: string; tag: string; label: string; content: string;
  start: number; end: number; parent: string | null; hidden: boolean; blend: string; clippingMask: boolean;
  fillType: string; fillUri: string; shape: string; mediaMode: string; fillColor: RAnim; size: number[]; radius: number;
  fontSize: number; fontFamily: string; fontWeight: number; align: string; wrapWidth: number; lineHeight: number; fontFile: string; effects: REffect[]; children: RLayer[];
  loc: RAnim; sc: RAnim; rot: RAnim; pivot: RAnim; op: RAnim; skew: RAnim;
  innerW: number; innerH: number; innerBg: string;
  retime: string; cut: number; retimeIn: number; retimeOut: number; retimeLength: number; totalTime: number; fps: number; hostFps: number; speed: number;
}

export interface WorldEntry { layer: RLayer; worldM: Mat; }
export interface RefPrepared {
  width: number; height: number; totalTime: number; fps: number;
  render: (ctx: CanvasRenderingContext2D, outW: number, outH: number, timeMs: number) => void;
  renderLayerMap: (ctx: CanvasRenderingContext2D, outW: number, outH: number, timeMs: number) => { map: Map<number, WorldEntry> };
}

const parseE = (s: string | null): number[] => {
  if (!s) return [];
  const t = s.trim();
  if (t === 'true') return [1];
  if (t === 'false') return [0];
  if (t.startsWith('#')) {
    const hex = t.slice(1);
    if (hex.length === 6) { const n = parseInt(hex, 16); return [1, ((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; }
    const n = parseInt(hex, 16) >>> 0;
    return [((n >>> 24) & 255) / 255, ((n >>> 16) & 255) / 255, ((n >>> 8) & 255) / 255, (n & 255) / 255];
  }
  return t.split(/[\s,]+/).map(Number).filter(Number.isFinite);
};
const EMPTY: RAnim = { value: [], keys: [], loop: 0, loopPause: 0 };

function parseAnim(el: Element | null): RAnim {
  if (!el) return EMPTY;
  const keys: Key[] = [];
  for (const k of Array.from(el.children).filter(c => c.tagName === 'kf')) {
    const t = parseFloat(k.getAttribute('t') || '0');
    if (Number.isFinite(t)) keys.push({ t, v: parseE(k.getAttribute('v')), e: parseEasing(k.getAttribute('e')) });
  }
  keys.sort((a, b) => a.t - b.t);
  const lp = parseFloat(el.getAttribute('loopPause') || '0');
  return {
    value: parseE(el.getAttribute('value')), keys,
    loop: el.getAttribute('loop') === 'pingpong' ? 2 : el.getAttribute('loop') === 'repeat' ? 1 : 0,
    loopPause: Number.isFinite(lp) ? Math.max(0, Math.min(0.95, lp)) : 0,
  };
}
const atC = (v: number[], i: number, fb: number) => (i < v.length ? v[i] : fb);
function animGet(a: RAnim, i: number, tIn: number, fb: number): number {
  if (!a.keys.length) return a.value.length ? atC(a.value, i, fb) : fb;
  let t = tIn;
  const first = a.keys[0], last = a.keys[a.keys.length - 1];
  if (a.loop && a.keys.length > 1) {
    const s0 = first.t, e0 = last.t, span = e0 - s0;
    if (span > 1e-6 && t >= s0) {
      if (a.loop === 2) {
        const cyc = 2 * span + a.loopPause;
        let ph = (t - s0) % cyc; if (ph < 0) ph += cyc;
        if (ph < span) t = s0 + ph; else if (ph < span + a.loopPause) t = e0; else t = s0 + (2 * span + a.loopPause - ph);
      } else {
        const cyc = span + a.loopPause;
        let ph = (t - s0) % cyc; if (ph < 0) ph += cyc;
        t = ph < span ? s0 + ph : e0;
      }
    }
  }
  if (a.lead && t < first.t) {
    if (t <= 0) return atC(a.lead, i, fb);
    const u = t / first.t;
    return atC(a.lead, i, fb) + (atC(first.v, i, fb) - atC(a.lead, i, fb)) * u;
  }
  if (t <= first.t) return atC(first.v, i, fb);
  if (t >= last.t) return atC(last.v, i, fb);
  let lo = 0, hi = a.keys.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (a.keys[m].t <= t) lo = m; else hi = m; }
  const ka = a.keys[lo], kb = a.keys[hi];
  const u = ease(kb.e, kb.t > ka.t ? (t - ka.t) / (kb.t - ka.t) : 0);
  return atC(ka.v, i, fb) + (atC(kb.v, i, fb) - atC(ka.v, i, fb)) * u;
}

const nAttr = (el: Element, k: string, d: number) => { const a = el.getAttribute(k); if (a === null || a.trim() === '') return d; const v = Number(a); return Number.isFinite(v) ? v : d; };
const mul = (m: Mat, n: Mat): Mat => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];
const T = (x: number, y: number): Mat => [1, 0, 0, 1, x, y];
const R = (d: number): Mat => { const r = d * Math.PI / 180; return [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0]; };
const S = (x: number, y: number): Mat => [x, 0, 0, y, 0, 0];

function fontFor(raw: string): { family: string; weight: number } {
  if (!raw.startsWith('imported?')) return { family: raw || 'sans-serif', weight: 700 };
  let stem = (raw.match(/[?&]name=([^&]+)/)?.[1] || '').toLowerCase();
  try { stem = decodeURIComponent(stem); } catch {}
  stem = stem.replace(/\.ttf$/i, '');
  if (/script|westay/.test(stem)) return { family: 'Dancing Script', weight: 600 };
  if (/extenda|condens|narrow|tall/.test(stem)) return { family: 'Antonio', weight: 700 };
  if (/philadelphia/.test(stem)) return { family: 'Playfair Display', weight: 600 };
  if (/jimmy|collins/.test(stem)) return { family: 'Caveat', weight: 600 };
  if (/cool/.test(stem)) return { family: 'Permanent Marker', weight: 400 };
  return { family: 'Inter', weight: 600 };
}

export function importedFontAlias(fname: string): string {
  let h = 5381;
  const s = String(fname).toLowerCase();
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return 'amfont_' + h.toString(36);
}

const loadedFonts = new Map<string, Promise<boolean>>();
function loadFontUrl(family: string, url: string, weight = '100 900'): Promise<boolean> {
  const key = family + '|' + url;
  if (!loadedFonts.has(key)) {
    loadedFonts.set(key, (async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) return false;
        const face = new FontFace(family, await res.arrayBuffer(), { weight });
        await face.load();
        document.fonts.add(face);
        return true;
      } catch { return false; }
    })());
  }
  return loadedFonts.get(key)!;
}

function loadLayerFont(l: RLayer, rawFont: string): Promise<void> {
  return (async () => {
    if (l.fontFile) {
      const alias = importedFontAlias(l.fontFile);
      const ok = await loadFontUrl(alias, '/api/fontfile?name=' + encodeURIComponent(l.fontFile));
      if (ok) { l.fontFamily = alias; return; }
    }
    const fb = fontFor(rawFont);
    l.fontFamily = fb.family; l.fontWeight = fb.weight;
    await loadFontUrl(fb.family, `/api/font?family=${encodeURIComponent(fb.family)}&weight=${fb.weight}&italic=0`, String(fb.weight));
  })();
}

function parseLayers(sceneEl: Element): RLayer[] {
  const sceneFps = nAttr(sceneEl, 'fps', 60);
  const out: RLayer[] = [];
  for (const el of Array.from(sceneEl.children)) {
    if (!['shape', 'text', 'embedScene', 'group', 'nullobj', 'drawing', 'camera', 'light'].includes(el.tagName)) continue;
    const tr = el.querySelector(':scope > transform');
    const st = nAttr(el, 'startTime', 0), en = Math.max(st, nAttr(el, 'endTime', st));
    const loc = parseAnim(tr?.querySelector(':scope > location') ?? null);
    if (en > st && loc.keys.length >= 2) {
      const frame = (1000 / sceneFps) / (en - st), k0 = loc.keys[0], k1 = loc.keys[1];
      if (k0.t > 0 && k0.t < frame && k1.t > k0.t) {
        const back = 0.75 * k0.t / (k1.t - k0.t);
        loc.lead = k0.v.map((v, i) => v - back * (k1.v[i] - v));
      }
    }
    const propVal = (n: string, d: number[]) => {
      const p = Array.from(el.children).find(c => c.tagName === 'property' && c.getAttribute('name') === n);
      const v = p ? parseE(p.getAttribute('value')) : [];
      return v.length ? v : d;
    };
    const size = propVal('size', [100, 100]);
    const rad = propVal('cornerRadius', [25])[0];
    const sub = Array.from(el.children).find(c => c.tagName === 'scene');
    const speedMap = parseAnim(el.querySelector(':scope > speedMap'));
    const fallbackSpeed = el.getAttribute('speed') ? parseFloat(el.getAttribute('speed')!) : 1;
    const speed = speedMap.value.length || speedMap.keys.length ? animGet(speedMap, 0, 0, fallbackSpeed) : fallbackSpeed;
    const effects: REffect[] = Array.from(el.children).filter(c => c.tagName === 'effect').map(e => {
      const props: Record<string, RAnim> = {};
      for (const p of Array.from(e.children).filter(c => c.tagName === 'property')) { const n = p.getAttribute('name'); if (n) props[n] = parseAnim(p); }
      return { id: (e.getAttribute('id') || '').toLowerCase(), props };
    });
    const rawFont = el.getAttribute('font') || '';
    const fnt = fontFor(rawFont);
    const fnameM = rawFont.match(/[?&]name=([^&]+)/);
    let fontFile = ''; try { fontFile = fnameM ? decodeURIComponent(fnameM[1]) : ''; } catch {}
    const innerW = sub ? nAttr(sub, 'width', 1080) : 1080, innerH = sub ? nAttr(sub, 'height', 1080) : 1080;
    out.push({
      id: el.getAttribute('id') || String(out.length), tag: el.tagName, label: el.getAttribute('label') || el.getAttribute('id') || '',
      content: el.querySelector(':scope > content')?.textContent || '',
      start: st, end: en, parent: el.getAttribute('parent'), hidden: el.getAttribute('hidden') === 'true',
      blend: (el.getAttribute('blending') || '').toLowerCase(), clippingMask: el.getAttribute('clippingMask') === 'true',
      loc, sc: parseAnim(tr?.querySelector(':scope > scale') ?? null), rot: parseAnim(tr?.querySelector(':scope > rotation') ?? null),
      pivot: parseAnim(tr?.querySelector(':scope > pivot') ?? null), op: parseAnim(tr?.querySelector(':scope > opacity') ?? null),
      skew: parseAnim(tr?.querySelector(':scope > skew') ?? null),
      fillType: el.getAttribute('fillType') || '', fillUri: el.getAttribute('fillImage') || el.getAttribute('fillVideo') || '',
      shape: el.getAttribute('s') || '.rect', mediaMode: el.getAttribute('mediaFillMode') || 'fill', fillColor: parseAnim(el.querySelector(':scope > fillColor')),
      size: size.length >= 2 ? size : [100, 100], radius: Number.isFinite(rad) ? rad : 25,
      fontSize: Math.max(0.03, nAttr(el, 'size', 18) * 3), fontFamily: fnt.family, fontWeight: nAttr(el, 'weight', 400), align: el.getAttribute('align') || 'left', wrapWidth: nAttr(el, 'wrapWidth', 0), lineHeight: 1, fontFile, effects,
      children: sub ? parseLayers(sub) : [], innerW, innerH, innerBg: sub ? (sub.getAttribute('bgcolor') || '#00000000') : '#00000000',
      retime: sub?.getAttribute('retime') || 'off', cut: Math.max(0, nAttr(el, 'inTime', 0)),
      retimeIn: nAttr(el, 'retimeIn', 0), retimeOut: nAttr(el, 'retimeOut', 0),
      retimeLength: el.hasAttribute('retimeLength') ? nAttr(el, 'retimeLength', -1) : -1,
      totalTime: sub ? nAttr(sub, 'totalTime', 0) : 0, fps: sub ? nAttr(sub, 'fps', sceneFps) : sceneFps, hostFps: sceneFps,
      speed: speed > 0 && Number.isFinite(speed) ? speed : 1,
    });
  }
  return out;
}

interface P { x: number; y: number; z: number; sx: number; sy: number; rot: number; px: number; py: number; }

export async function prepareReference(xmlText: string, images: Map<string, CanvasImageSource & { width?: number; naturalWidth?: number }>): Promise<RefPrepared> {
  await initEasing('/easing.wasm');
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const root = doc.documentElement.tagName === 'scene' ? doc.documentElement : doc.querySelector('scene')!;
  const fps = Math.max(1, nAttr(root, 'fps', 30));
  const width = nAttr(root, 'width', 1080), height = nAttr(root, 'height', 1080);
  const rootBg = parseE(root.getAttribute('bgcolor') || '#ffffffff');
  const bgCss = `rgba(${Math.round((rootBg[1] ?? 1) * 255)},${Math.round((rootBg[2] ?? 1) * 255)},${Math.round((rootBg[3] ?? 1) * 255)},${rootBg[0] ?? 1})`;
  const layers = parseLayers(root);

  const fontJobs: Promise<void>[] = [];
  const collectFonts = (lv: RLayer[]) => { for (const l of lv) { if (l.tag === 'text') fontJobs.push(loadLayerFont(l, l.fontFile ? 'imported?name=' + l.fontFile : l.fontFamily)); collectFonts(l.children); } };
  collectFonts(layers);
  await Promise.all(fontJobs);

  const activeAt = (l: RLayer, ms: number) => {
    if (l.hidden || l.end <= l.start) return false;
    const perMs = Math.max(1, l.hostFps) / 1000;
    const mid = Math.floor(ms * perMs + 0.1) + 0.5;
    return l.start * perMs < mid && mid <= l.end * perMs;
  };
  const steppedMs = (l: RLayer, ms: number): number => {
    if (l.end <= l.start) return ms;
    for (const e of l.effects) {
      if (!e.id.endsWith('.timequant') || !e.props.stepsPerSecond) continue;
      const f = animGet(e.props.stepsPerSecond, 0, (ms - l.start) / (l.end - l.start), 0);
      if (f > 0) return Math.floor((ms - l.start) * f / 1000) * (1000 / f) + l.start;
    }
    return ms;
  };
  const localT = (l: RLayer, ms: number) => l.end > l.start ? (steppedMs(l, ms) - l.start) / (l.end - l.start) : 0;

  const retimedTime = (g: RLayer, timeMs: number) => {
    const at = steppedMs(g, Math.max(g.start, Math.min(timeMs, g.end))), origin = g.start - g.cut, local = at - origin;
    if (g.retime === 'off') return local * g.speed;
    const toMid = (len: number, f: number) => { const last = Math.floor(Math.max(0, len) * f / 1000 + 1e-9); return Math.floor((2 * last + 1) * 500 / f); };
    const sceneEnd = toMid(g.totalTime, g.fps);
    if (g.retime === 'blank') return local < sceneEnd ? Math.round(local) : -1;
    const layerEnd = toMid(g.retimeLength >= 0 ? g.retimeLength : g.end - origin, g.hostFps);
    const inT = Math.max(0, Math.min(sceneEnd, g.retimeIn)), outT = g.retimeOut > 0 ? Math.max(inT, Math.min(sceneEnd, g.retimeOut)) : sceneEnd;
    const outro = layerEnd - (sceneEnd - outT);
    let t = local;
    if (local >= outro) t = outT + (local - outro); else if (local < inT) t = local;
    else {
      const into = local - inT, room = outro - inT, mid = outT - inT;
      if (g.retime === 'stretch') t = inT + into * mid / room;
      else if (g.retime === 'loop') t = inT + (mid > 0 ? into % mid : 0);
      else if (g.retime === 'loop-stretch' && mid > 0) { const each = room / Math.max(1, Math.round(room / mid)); t = inT + (into % each) * mid / each; }
      else t = inT + Math.min(into, mid);
    }
    return Math.round(t);
  };

  const effParam = (e: REffect, n: string, t: number, fb: number) => e.props[n] ? animGet(e.props[n], 0, t, fb) : fb;
  const colorCss = (a: RAnim, t: number) => {
    if (!a.value.length && !a.keys.length) return 'rgba(255,255,255,1)';
    const al = animGet(a, 0, t, 1), r = animGet(a, 1, t, 1), g = animGet(a, 2, t, 1), b = animGet(a, 3, t, 1);
    return `rgba(${Math.round(Math.max(0, Math.min(1, r)) * 255)},${Math.round(Math.max(0, Math.min(1, g)) * 255)},${Math.round(Math.max(0, Math.min(1, b)) * 255)},${Math.max(0, Math.min(1, al))})`;
  };

  const pathOf = (ctx: CanvasRenderingContext2D, l: RLayer) => {
    const sw = Math.abs(l.size[0]), sh = Math.abs(l.size[1]);
    ctx.beginPath();
    if (l.shape === '.ellipse' || l.shape === '.circle') ctx.ellipse(0, 0, sw, sh, 0, 0, Math.PI * 2);
    else if (l.shape === '.roundrect') ctx.roundRect(-sw, -sh, sw * 2, sh * 2, Math.max(0, l.radius));
    else ctx.rect(-sw, -sh, sw * 2, sh * 2);
  };

  const drawLeafContent = (ctx: CanvasRenderingContext2D, l: RLayer, ms: number, overrideColor?: string) => {
    const t = localT(l, ms);
    const wEff = l.effects.find(e => e.id.endsWith('.wipe2'));
    ctx.save();
    if (wEff) {
      const st = effParam(wEff, 'start', t, 0), en = effParam(wEff, 'end', t, 1), frac = Math.max(0, Math.min(1, en - st));
      if (frac <= 0.0005) { ctx.restore(); return; }
      const ang = effParam(wEff, 'angle', t, 90) * Math.PI / 180, dx = Math.cos(ang), dy = Math.sin(ang), span = Math.max(Math.abs(l.size[0]), Math.abs(l.size[1]), 200) * 6;
      const lo = -span + st * span * 2, hi = lo + frac * span * 2, nx = -dy, ny = dx;
      ctx.beginPath();
      ctx.moveTo(lo * dx + nx * span, lo * dy + ny * span); ctx.lineTo(lo * dx - nx * span, lo * dy - ny * span);
      ctx.lineTo(hi * dx - nx * span, hi * dy - ny * span); ctx.lineTo(hi * dx + nx * span, hi * dy + ny * span); ctx.closePath(); ctx.clip();
    }
    const op = Math.max(0, Math.min(1, animGet(l.op, 0, t, 1)));
    ctx.globalAlpha = overrideColor ? 1 : op;
    if (l.tag === 'text') {
      ctx.fillStyle = overrideColor || colorCss(l.fillColor, t);
      ctx.font = `${l.fontWeight} ${l.fontSize}px "${l.fontFamily}", sans-serif`;
      ctx.textAlign = l.align === 'left' ? 'left' : l.align === 'right' ? 'right' : 'center';
      ctx.textBaseline = 'middle';
      const lines: string[] = [];
      const maxW = l.wrapWidth > 0 ? l.wrapWidth : 0;
      for (const para of l.content.split(/\n/)) {
        if (!maxW) { lines.push(para); continue; }
        const words = para.split(/\s+/).filter(Boolean);
        let cur = '';
        for (const w of words) {
          const test = cur ? cur + ' ' + w : w;
          if (cur && ctx.measureText(test).width > maxW) { lines.push(cur); cur = w; }
          else cur = test;
        }
        lines.push(cur);
      }
      const lh = l.fontSize * l.lineHeight;
      lines.forEach((ln, i) => ctx.fillText(ln, 0, (i - (lines.length - 1) / 2) * lh));
    } else {
      pathOf(ctx, l);
      if (!overrideColor && (l.fillType === 'media' || (l.fillUri && l.fillType !== 'color'))) {
        const img = images.get(l.fillUri);
        if (img) {
          ctx.save(); ctx.clip();
          const iw = (img as HTMLImageElement).naturalWidth || (img as HTMLCanvasElement).width || 1, ih = (img as HTMLImageElement).naturalHeight || (img as HTMLCanvasElement).height || 1;
          const sw = Math.abs(l.size[0]) * 2, sh = Math.abs(l.size[1]) * 2;
          const k = l.mediaMode === 'stretch' ? 1 : (l.mediaMode === 'fit' ? Math.min(sw / iw, sh / ih) : Math.max(sw / iw, sh / ih));
          const dw = iw * k, dh = ih * k;
          ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
          ctx.restore();
        } else { ctx.fillStyle = 'rgba(140,150,170,1)'; ctx.fill(); }
      } else {
        ctx.fillStyle = overrideColor || colorCss(l.fillColor, t);
        ctx.fill();
      }
    }
    ctx.restore();
  };

  const blendToCanvas = (s: string): GlobalCompositeOperation => {
    if (s === 'screen') return 'screen';
    if (s === 'lighter' || s === 'add' || s === 'linear-dodge' || s === 'plus') return 'lighter';
    if (s === 'multiply') return 'multiply';
    if (s === 'overlay') return 'overlay';
    if (s === 'difference' || s === 'diff') return 'difference';
    if (s === 'lighten') return 'lighten';
    if (s === 'darken') return 'darken';
    return 'source-over';
  };

  const groupScratch: HTMLCanvasElement[] = [];
  const makeScratch = (w: number, h: number): HTMLCanvasElement => {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  };
  let leafScratch: HTMLCanvasElement | null = null, maskScratch: HTMLCanvasElement | null = null;

  const drawSceneLeaves = (
    target: CanvasRenderingContext2D,
    lv: RLayer[],
    sceneW: number,
    tMs: number,
    W: number,
    H: number,
    colorMode: boolean,
    idMap: Map<number, WorldEntry>,
    seq: { n: number },
    worldLogical: Mat,
    groupDepth = 0,
  ) => {
    const kx = W / width, ky = H / height;
    const groupAt = (d: number) => { while (groupScratch.length <= d) groupScratch.push(makeScratch(W, H)); const c = groupScratch[d]; if (c.width !== W || c.height !== H) { c.width = W; c.height = H; } return c; };
    const leafBuf = () => { if (!leafScratch) leafScratch = makeScratch(W, H); else if (leafScratch.width !== W || leafScratch.height !== H) { leafScratch.width = W; leafScratch.height = H; } return leafScratch; };
    const maskBuf = () => { if (!maskScratch) maskScratch = makeScratch(W, H); else if (maskScratch.width !== W || maskScratch.height !== H) { maskScratch.width = W; maskScratch.height = H; } return maskScratch; };

    const eff = (l: RLayer, depth = 0): P => {
      const t = localT(l, tMs);
      const own: P = {
        x: animGet(l.loc, 0, t, 0), y: animGet(l.loc, 1, t, 0), z: animGet(l.loc, 2, t, 0),
        sx: animGet(l.sc, 0, t, 1), sy: animGet(l.sc, 1, t, 1), rot: animGet(l.rot, 0, t, 0),
        px: animGet(l.pivot, 0, t, 0), py: animGet(l.pivot, 1, t, 0),
      };
      if (l.parent && depth < 16) {
        const pl = lv.find(s => s.id === l.parent && s !== l);
        if (pl) {
          const p = eff(pl, depth + 1);
          const ox = own.x * p.sx, oy = own.y * p.sy, rr = p.rot * Math.PI / 180;
          return { x: p.x + ox * Math.cos(rr) - oy * Math.sin(rr), y: p.y + ox * Math.sin(rr) + oy * Math.cos(rr), z: p.z + own.z, sx: own.sx * p.sx, sy: own.sy * p.sy, rot: own.rot + p.rot, px: own.px, py: own.py };
        }
      }
      return own;
    };

    const matrixFor = (p: P, l: RLayer): Mat => {
      const t = localT(l, tMs);
      let m = mul(T(p.x, p.y), T(p.px, p.py));
      m = mul(m, R(p.rot));
      m = mul(m, [1, Math.tan(animGet(l.skew, 1, t, 0) * Math.PI / 180), Math.tan(animGet(l.skew, 0, t, 0) * Math.PI / 180), 1, 0, 0]);
      m = mul(m, S(p.sx, p.sy));
      return mul(m, T(-p.px, -p.py));
    };

    const isolatedLayer = (l: RLayer, mScene: Mat, depth: number): HTMLCanvasElement => {
      if (l.tag === 'embedScene' || l.tag === 'group') {
        const lc = groupAt(depth);
        lc.width = W; lc.height = H; // resize/clear resets state
        const c = lc.getContext('2d')!;
        const ci = retimedTime(l, tMs);
        if (ci < 0) return lc;
        const inside = mul(mScene, T(-l.innerW / 2, -l.innerH / 2));
        const innerWorld = mul(worldLogical, inside);
        const innerBgP = parseE(l.innerBg);
        if (innerBgP.length >= 4 && innerBgP[0] > 0.01) {
          c.save();
          const bgM = mul(innerWorld, [1, 0, 0, 1, l.innerW / 2, l.innerH / 2]);
          c.setTransform(bgM[0] * kx, bgM[1] * kx, bgM[2] * ky, bgM[3] * ky, bgM[4] * kx, bgM[5] * ky);
          c.fillStyle = `rgba(${Math.round(innerBgP[1] * 255)},${Math.round(innerBgP[2] * 255)},${Math.round(innerBgP[3] * 255)},${innerBgP[0]})`;
          c.fillRect(-l.innerW / 2, -l.innerH / 2, l.innerW, l.innerH);
          c.restore();
        }
        drawSceneLeaves(c, l.children, l.innerW, ci, W, H, colorMode, idMap, seq, innerWorld, depth + 1);
        return lc;
      }
      const lc = leafBuf(); lc.width = W; lc.height = H;
      const c = lc.getContext('2d')!;
      const mWorld = mul(worldLogical, mScene);
      c.save();
      c.setTransform(mWorld[0] * kx, mWorld[1] * kx, mWorld[2] * ky, mWorld[3] * ky, mWorld[4] * kx, mWorld[5] * ky);
      drawLeafContent(c, l, tMs, undefined);
      c.restore();
      return lc;
    };

    const compositeIsolated = (targetC: CanvasRenderingContext2D, canvas: HTMLCanvasElement, op: number, blend: GlobalCompositeOperation) => {
      targetC.save();
      targetC.setTransform(1, 0, 0, 1, 0, 0);
      targetC.globalAlpha = op;
      targetC.globalCompositeOperation = blend;
      targetC.drawImage(canvas, 0, 0);
      targetC.restore();
    };

    for (let i = 0; i < lv.length; i++) {
      const l = lv[i];
      if (l.tag === 'nullobj' || l.tag === 'camera' || l.tag === 'light' || !activeAt(l, tMs)) continue;
      const mScene = matrixFor(eff(l), l);
      const mWorld = mul(worldLogical, mScene);
      const op = Math.max(0, Math.min(1, animGet(l.op, 0, localT(l, tMs), 1)));
      if (op <= 0.001 && l.blend !== 'mask' && l.blend !== 'exclude') continue;

      if (l.blend === 'mask' || l.blend === 'exclude') {
        // Mask applies to the whole current canvas (which is isolated per group when inside a group with masks).
        const mc = maskBuf(); mc.width = W; mc.height = H;
        const mcCtx = mc.getContext('2d')!;
        mcCtx.save();
        mcCtx.setTransform(mWorld[0] * kx, mWorld[1] * kx, mWorld[2] * ky, mWorld[3] * ky, mWorld[4] * kx, mWorld[5] * ky);
        drawLeafContent(mcCtx, l, tMs, undefined);
        mcCtx.restore();
        target.save();
        target.setTransform(1, 0, 0, 1, 0, 0);
        target.globalAlpha = 1;
        target.globalCompositeOperation = l.blend === 'mask' ? 'destination-in' : 'destination-out';
        target.drawImage(mc, 0, 0);
        target.restore();
        continue;
      }

      let runEnd = i + 1;
      while (runEnd < lv.length && lv[runEnd].clippingMask) runEnd++;

      const isGroup = l.tag === 'embedScene' || l.tag === 'group';
      const groupHasMaskOrStack = isGroup && l.children.some(ch => ch.blend === 'mask' || ch.blend === 'exclude');
      const needIsolated = isGroup || runEnd > i + 1 || groupHasMaskOrStack || op < 0.999 || l.blend !== '' && l.blend !== 'normal';

      if (colorMode && !isGroup) {
        const cid = ++seq.n;
        idMap.set(cid, { layer: l, worldM: [mWorld[0] * kx, mWorld[1] * kx, mWorld[2] * ky, mWorld[3] * ky, mWorld[4] * kx, mWorld[5] * ky] });
        const c0 = 16 + ((cid >> 6) & 7) * 32, c1 = 16 + ((cid >> 3) & 7) * 32, c2 = 16 + (cid & 7) * 32;
        target.save();
        target.setTransform(mWorld[0] * kx, mWorld[1] * kx, mWorld[2] * ky, mWorld[3] * ky, mWorld[4] * kx, mWorld[5] * ky);
        target.globalCompositeOperation = 'source-over';
        drawLeafContent(target, l, tMs, `rgb(${c0},${c1},${c2})`);
        target.restore();
        i = runEnd - 1;
        continue;
      }

      if (!needIsolated) {
        // Fast path: draw directly onto target with full world transform, layer opacity applied inside drawLeafContent.
        target.save();
        target.setTransform(mWorld[0] * kx, mWorld[1] * kx, mWorld[2] * ky, mWorld[3] * ky, mWorld[4] * kx, mWorld[5] * ky);
        drawLeafContent(target, l, tMs, undefined);
        target.restore();
      } else {
        const baseC = isolatedLayer(l, mScene, groupDepth);
        if (runEnd > i + 1) {
          const runC = groupAt(groupDepth + 1); runC.width = W; runC.height = H;
          const rc = runC.getContext('2d')!;
          // Base was rendered without its own global alpha in isolatedLayer (leaf alpha includes op inside drawLeafContent).
          // If base is a group or leaf, baseC alpha already has op baked for leaves; for group apply op here once.
          // To keep alpha exact, draw base with 1 for leaves (already inside) and group op via globalAlpha.
          rc.save(); rc.globalAlpha = isGroup ? op : 1; rc.globalCompositeOperation = 'source-over'; rc.drawImage(baseC, 0, 0); rc.restore();
          for (let k = i + 1; k < runEnd; k++) {
            const ch = lv[k];
            if (ch.tag === 'nullobj' || ch.tag === 'camera' || ch.tag === 'light' || !activeAt(ch, tMs)) continue;
            if (ch.blend === 'mask' || ch.blend === 'exclude') {
              const cm = mul(worldLogical, matrixFor(eff(ch), ch));
              const mcx = maskBuf(); mcx.width = W; mcx.height = H;
              const mctx = mcx.getContext('2d')!;
              mctx.setTransform(cm[0] * kx, cm[1] * kx, cm[2] * ky, cm[3] * ky, cm[4] * kx, cm[5] * ky);
              drawLeafContent(mctx, ch, tMs, undefined);
              rc.save(); rc.globalAlpha = 1; rc.globalCompositeOperation = ch.blend === 'mask' ? 'destination-in' : 'destination-out'; rc.drawImage(mcx, 0, 0); rc.restore();
              continue;
            }
            const cmScene = matrixFor(eff(ch), ch);
            const chC = isolatedLayer(ch, cmScene, groupDepth + 2);
            const chOp = Math.max(0, Math.min(1, animGet(ch.op, 0, localT(ch, tMs), 1)));
            rc.save(); rc.globalAlpha = ch.tag === 'embedScene' || ch.tag === 'group' ? chOp : 1; rc.globalCompositeOperation = 'source-atop'; rc.drawImage(chC, 0, 0); rc.restore();
          }
          compositeIsolated(target, runC, 1, blendToCanvas(l.blend));
        } else {
          compositeIsolated(target, baseC, colorMode ? 1 : (isGroup ? op : 1), blendToCanvas(l.blend));
        }
      }
      i = runEnd - 1;
    }
  };

  const render = (ctx: CanvasRenderingContext2D, outW: number, outH: number, timeMs: number) => {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = bgCss; ctx.fillRect(0, 0, outW, outH);
    drawSceneLeaves(ctx, layers, width, timeMs, outW, outH, false, new Map(), { n: 0 }, [1, 0, 0, 1, 0, 0], 0);
    ctx.restore();
  };

  const renderLayerMap = (ctx: CanvasRenderingContext2D, outW: number, outH: number, timeMs: number) => {
    const idMap = new Map<number, WorldEntry>();
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, outW, outH);
    drawSceneLeaves(ctx, layers, width, timeMs, outW, outH, true, idMap, { n: 0 }, [1, 0, 0, 1, 0, 0], 0);
    ctx.restore();
    return { map: idMap };
  };

  return { width, height, totalTime: nAttr(root, 'totalTime', 10000), fps, render, renderLayerMap };
}
