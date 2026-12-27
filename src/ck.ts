import type { CanvasKit, Typeface } from 'canvaskit-wasm';
import { evalAnim, type Scene, type TextSpec, type Layer } from './amxml';

declare global {
  interface Window {
    CanvasKitInit?: (opts: { locateFile?: (file: string) => string }) => Promise<CanvasKit>;
  }
}

export interface SkslPerf {
  tier: 'fast' | 'medium' | 'slow';
  maxSide: number;
  maxPixels: number;
  calMs: number;
}

export interface CkEnv {
  ck: CanvasKit;
  sans: Typeface;
  sansBold: Typeface;
  serif: Typeface;
  mono: Typeface;
  skslPerf: SkslPerf;
}

function measureSkslPerf(ck: CanvasKit): SkslPerf {
  const fast: SkslPerf = { tier: 'fast', maxSide: 1400, maxPixels: 1_300_000, calMs: 0 };
  let rt: any = null, surf: any = null, sh: any = null, p: any = null;
  try {
    const sksl = 'half4 main(float2 c){ float acc=0.0; for(int i=0;i<24;i++){ acc += sin(c.x*0.1+float(i))*cos(c.y*0.1+float(i)*0.7); } return half4(acc*0.01+0.5, 0.2, 0.3, 1.0); }';
    rt = ck.RuntimeEffect.Make(sksl, () => {});
    if (!rt) return fast;
    surf = ck.MakeSurface(32, 32);
    const drawOnce = () => {
      sh = rt.makeShader(new Float32Array(rt.getUniformFloatCount()));
      p = new ck.Paint();
      p.setShader(sh);
      surf.getCanvas().drawRect(ck.XYWHRect(0, 0, 32, 32), p);
      surf.flush();
      p.delete(); p = null;
      sh.delete(); sh = null;
    };
    drawOnce();
    const t0 = performance.now();
    drawOnce();
    const calMs = performance.now() - t0;
    if (calMs >= 60) return { tier: 'slow', maxSide: 80, maxPixels: 6_400, calMs };
    if (calMs >= 20) return { tier: 'medium', maxSide: 512, maxPixels: 262_144, calMs };
    return { ...fast, calMs };
  } catch {
    return fast;
  } finally {
    for (const o of [p, sh, surf, rt]) { try { o?.delete?.(); } catch { } }
  }
}

let envPromise: Promise<CkEnv | null> | null = null;
let env: CkEnv | null = null;
const customFonts = new Map<string, Typeface>();
const inflightFonts = new Map<string, Promise<Typeface | null>>();
const fontBuffers = new Map<string, ArrayBuffer>();
const importedAliases = new Map<string, string>();
let fontProvider: any = null;
const registeredAliases = new Set<string>();

function ensureProvider(): any {
  if (!env) return null;
  if (!fontProvider) {
    try {
      fontProvider = env.ck.TypefaceFontProvider.Make();
      const sans = fontBuffers.get('default:sans'), bold = fontBuffers.get('default:sansBold'), serif = fontBuffers.get('default:serif'), mono = fontBuffers.get('default:mono');
      const reg = (buf: ArrayBuffer | undefined, names: string[]) => { if (!buf) return; for (const n of names) { try { fontProvider.registerFont(buf, n); registeredAliases.add(n); } catch { } } };
      reg(sans, ['sans-serif', 'DejaVu Sans']);
      reg(bold, ['DejaVu Sans Bold']);
      reg(serif, ['serif', 'DejaVu Serif']);
      reg(mono, ['monospace', 'DejaVu Sans Mono']);
    } catch { fontProvider = null; return null; }
  }
  for (const [alias, bytes] of fontBuffers) {
    if (registeredAliases.has(alias)) continue;
    try { fontProvider.registerFont(bytes, alias); registeredAliases.add(alias); } catch { }
  }
  return fontProvider;
}

export function getParagraphProvider(): any {
  return ensureProvider();
}

export function fontAliasForText(txt: TextSpec, weightOverride?: number): string {
  if (weightOverride !== undefined) {
    const exact = fontKey(txt.family, weightOverride, txt.italic);
    if (fontBuffers.has(exact) || customFonts.has(exact)) return exact;
    const nearest = fontKey(txt.family, Math.max(100, Math.min(900, Math.round(weightOverride / 100) * 100)), txt.italic);
    if (fontBuffers.has(nearest) || customFonts.has(nearest)) return nearest;
  }
  if (txt.source === 'imported' || txt.fontFile) {
    const names = [txt.fontFile, txt.family, txt.fontFile.split(/[\\/]/).pop() || '', (txt.fontFile.split(/[\\/]/).pop() || '').replace(/\.(ttf|otf)$/i, '')].filter(Boolean);
    for (const n of names) {
      const hit = importedAliases.get(n.toLowerCase());
      if (hit) return hit;
    }
  }
  return fontKey(txt.family, txt.weight, txt.italic);
}

function fontKey(family: string, weight: number, italic: boolean): string {
  return `${family.toLowerCase()}|${Math.round(weight)}|${italic ? 1 : 0}`;
}

export function registerImportedFont(name: string, bytes: ArrayBuffer): boolean {
  if (!env) return false;
  try {
    const face = env.ck.Typeface.MakeFreeTypeFaceFromData(bytes);
    if (!face) return false;
    const base = name.toLowerCase().split(/[\\/]/).pop() || name.toLowerCase();
    const stem = base.replace(/\.(ttf|otf)$/i, '');
    customFonts.set(`imp:${base}`, face);
    customFonts.set(`imp:${stem}`, face);
    const alias = `imported:${base}:${stem}`;
    fontBuffers.set(alias, bytes);
    importedAliases.set(base, alias);
    importedAliases.set(stem, alias);
    ensureProvider();
    return true;
  } catch { return false; }
}

export async function loadGoogleFont(family: string, weight: number, italic: boolean): Promise<Typeface | null> {
  if (!env || !family) return null;
  const key = fontKey(family, weight, italic);
  const hit = customFonts.get(key);
  if (hit) return hit;
  const inflight = inflightFonts.get(key);
  if (inflight) return inflight;
  const ck = env.ck;
  const job = (async (): Promise<Typeface | null> => {
    try {
      const url = `/api/font?family=${encodeURIComponent(family)}&weight=${Math.round(weight)}&italic=${italic ? 1 : 0}`;
      const res = await fetch(url);
      if (!res.ok) return null;
      const buf = await res.arrayBuffer();
      const face = ck.Typeface.MakeFreeTypeFaceFromData(buf);
      if (!face) return null;
      customFonts.set(key, face);
      fontBuffers.set(key, buf);
      ensureProvider();
      return face;
    } catch { return null; }
  })();
  inflightFonts.set(key, job);
  void job.then(() => { inflightFonts.delete(key); });
  return job;
}

function walkLayers(layers: Layer[], visit: (l: Layer) => void) {
  for (const l of layers) {
    visit(l);
    if (l.innerScene) walkLayers(l.innerScene.layers, visit);
  }
}

export async function prefetchSceneFonts(scene: Scene): Promise<void> {
  if (!env) return;
  const jobs: Promise<unknown>[] = [];
  const seen = new Set<string>();
  walkLayers(scene.layers, (l) => {
    const t: TextSpec | null = l.text;
    if (!t || !t.family || t.source === 'imported') return;
    if (t.source !== 'google' && /^(sans-serif|serif|monospace|system-ui|cursive)$/i.test(t.family)) return;
    let w = t.weight;
    for (const e of l.effects) if (!e.hidden && /fontweight/i.test(e.id)) w = Math.max(1, Math.min(1000, Math.round(evalAnim(e.props.weight, 0, 0.5, w))));
    const key = fontKey(t.family, w, t.italic);
    if (seen.has(key) || customFonts.has(key)) return;
    seen.add(key);
    jobs.push(loadGoogleFont(t.family, w, t.italic));
    const hasWeightFx = l.effects.some((e) => !e.hidden && /fontweight/i.test(e.id));
    if (hasWeightFx) {
      for (const wt of [100, 200, 300, 400, 500, 600, 700, 800, 900]) {
        const wk = fontKey(t.family, wt, t.italic);
        if (!seen.has(wk) && !customFonts.has(wk)) { seen.add(wk); jobs.push(loadGoogleFont(t.family, wt, t.italic)); }
      }
    }
  });
  if (!jobs.length) return;
  await Promise.race([
    Promise.allSettled(jobs),
    new Promise((resolve) => setTimeout(resolve, 9000)),
  ]);
}

export function typefaceFor(e: CkEnv, txt: TextSpec): Typeface {
  const fam = (txt.family || txt.font || '').toLowerCase().replace(/["']/g, '');
  const exact = customFonts.get(fontKey(fam, txt.weight, txt.italic));
  if (exact) return exact;
  const near = Math.max(100, Math.min(900, Math.round(txt.weight / 100) * 100));
  const nearHit = customFonts.get(fontKey(fam, near, txt.italic)) || customFonts.get(fontKey(fam, near, false));
  if (nearHit) return nearHit;
  const fw = customFonts.get(fontKey(fam, txt.weight, false));
  if (fw) return fw;
  const base = fam.split(',')[0].trim();
  const byFamily = customFonts.get(`imp:${base}`) || customFonts.get(`imp:${base.replace(/\.(ttf|otf)$/i, '')}`);
  if (byFamily) return byFamily;
  if (txt.fontFile) {
    const fileBase = txt.fontFile.toLowerCase().split(/[\\/]/).pop() || '';
    const byFile = customFonts.get(`imp:${fileBase}`) || customFonts.get(`imp:${fileBase.replace(/\.(ttf|otf)$/i, '')}`);
    if (byFile) return byFile;
  }
  if (/mono|courier|code/.test(fam)) return e.mono;
  if (/serif|times|georgia|lora|playfair|garamond|book/.test(fam)) return e.serif;
  if (txt.weight >= 600) return e.sansBold;
  return e.sans;
}

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${src}"]`);
    if (existing) {
      if (window.CanvasKitInit) { resolve(); return; }
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('CanvasKit script failed')), { once: true });
      return;
    }
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('CanvasKit script failed'));
    document.head.appendChild(s);
  });
}

export function getCkEnv(): CkEnv | null { return env; }

export function initCanvasKit(): Promise<CkEnv | null> {
  if (envPromise) return envPromise;
  envPromise = (async () => {
    try {
      await loadScript('/ck/canvaskit.js');
      if (!window.CanvasKitInit) return null;
      const ck = await window.CanvasKitInit({ locateFile: (f: string) => '/ck/' + f });
      const fetchFont = async (name: string) => (await fetch('/fonts/' + name)).arrayBuffer();
      const [sansBuf, boldBuf, serifBuf, monoBuf] = await Promise.all([
        fetchFont('DejaVuSans.ttf'), fetchFont('DejaVuSans-Bold.ttf'),
        fetchFont('DejaVuSerif.ttf'), fetchFont('DejaVuSansMono.ttf'),
      ]);
      const sans = ck.Typeface.MakeFreeTypeFaceFromData(sansBuf);
      const sansBold = ck.Typeface.MakeFreeTypeFaceFromData(boldBuf);
      const serif = ck.Typeface.MakeFreeTypeFaceFromData(serifBuf);
      const mono = ck.Typeface.MakeFreeTypeFaceFromData(monoBuf);
      if (!sans || !sansBold || !serif || !mono) return null;
      const skslPerf = measureSkslPerf(ck);
      env = { ck, sans, sansBold, serif, mono, skslPerf };
      fontBuffers.set('default:sans', sansBuf);
      fontBuffers.set('default:sansBold', boldBuf);
      fontBuffers.set('default:serif', serifBuf);
      fontBuffers.set('default:mono', monoBuf);
      ensureProvider();
      return env;
    } catch (err) {
      console.warn('CanvasKit failed to initialise, falling back to Canvas 2D', err);
      return null;
    }
  })();
  return envPromise;
}
