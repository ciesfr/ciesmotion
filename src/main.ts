import { exportMp4, decodeAudioTracksForExport, mixPcmTracks, ExportCancelledError } from './mp4export';
import { readZip, writeZip, type ZipEntries } from './zip';
import { parseScene, flattenLayers, type Layer, type MediaDecl, type Scene } from './amxml';
import { Renderer, mediaFilename, type MediaResource } from './render';
import { CkRenderer } from './ckrender';
import { initCanvasKit, prefetchSceneFonts, registerImportedFont } from './ck';
import { prefetchSceneEffects, prefetchEffectImages, sceneUnsupportedEffects } from './effectdefs';
import { parseModelFile, type ModelMesh, type OpenEntry } from './models';
import { initEasing } from './easing';
import { AudioEngine, type AudioSourceInfo } from './audio';
import { OmEngine } from './omengine';
import { replaceTextContent } from './xmledit';

interface MediaEntry {
  uri: string;
  filename: string;
  decl?: MediaDecl;
  kind: 'image' | 'video' | 'audio' | 'unknown';
  entryName?: string;
  originalRes: MediaResource;
  res: MediaResource;
  originalBytes?: Uint8Array;
  originalUrl?: string;
  originalThumb?: string;
  replaced: boolean;
  replacedBytes?: Uint8Array;
  replacedName?: string;
  replacedType?: string;
  replacedUrl?: string;
  thumb?: string;
  layerCount: number;
}

interface TextEntry {
  textIndex: number;
  id: string;
  occurrence: number;
  layer: Layer;
  original: string;
  value: string;
  edited: boolean;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('canvas');
const canvasBox = $('canvasBox');
const stageView = $('stageView');
const emptyState = $('emptyState');
const transport = $('transport');
const timeRange = $<HTMLInputElement>('timeRange');
const timeLabel = $('timeLabel');
const playBtn = $('playBtn');
const loopBtn = $('loopBtn');
const mediaList = $('mediaList');
const mediaCount = $('mediaCount');
const mediaHint = $('mediaHint');
const sceneInfo = $('sceneInfo');
const exportBtn = $<HTMLButtonElement>('exportBtn');
const exportMp4Btn = $<HTMLButtonElement>('exportMp4Btn');
const overlay = $('overlay');
const overlayText = $('overlayText');
const overlaySub = $('overlaySub');
const toastEl = $('toast');
const linkInput = $<HTMLInputElement>('linkInput');
const textSection = $('textSection');
const textCount = $('textCount');
const textHint = $('textHint');
const textList = $('textList');
const qualityRow = $('previewQuality');

interface State {
  scene: Scene | null;
  entries: ZipEntries | null;
  xmlText: string;
  xmlName: string;
  media: Map<string, MediaEntry>;
  list: MediaEntry[];
  texts: TextEntry[];
  renderer: { resize(w: number, h: number, dpr?: number): void; draw(t: number, playing: boolean): void; dispose?(): void } | null;
  rendererKind: 'Skia/WASM' | 'WebGL GPU' | 'Canvas 2D';
  previewQuality: number;
  time: number;
  playing: boolean;
  loop: boolean;
  raf: number;
  lastTs: number;
  objectUrls: string[];
  audio: AudioEngine | null;
}

function defaultPreviewQuality(): number {
  try {
    const mem = Number((navigator as Navigator & { deviceMemory?: number }).deviceMemory || 0);
    if (mem > 0 && mem <= 2) return 0.25;
    if ((typeof matchMedia === 'function' && matchMedia('(pointer:coarse)').matches) || (mem > 0 && mem <= 4)) return 0.5;
  } catch { }
  return 1;
}

function storedPreviewQuality(): number {
  try {
    const raw = localStorage.getItem('oms_preview_quality');
    if (raw === '0.5') return 0.5;
    if (raw === '0.25') return 0.25;
    if (raw === '1') return 1;
    return defaultPreviewQuality();
  } catch { return defaultPreviewQuality(); }
}

const state: State = {
  scene: null, entries: null, xmlText: '', xmlName: 'project.xml', media: new Map(), list: [], texts: [],
  renderer: null, rendererKind: 'Canvas 2D', previewQuality: storedPreviewQuality(), time: 0, playing: false, loop: true, raf: 0, lastTs: 0, objectUrls: [], audio: null,
};

let toastTimer = 0;
function toast(msg: string, isError = false) {
  toastEl.textContent = msg;
  toastEl.className = 'toast' + (isError ? ' error' : '');
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { toastEl.hidden = true; }, 4200);
}

function showOverlay(title: string, sub = '') {
  overlayText.textContent = title;
  overlaySub.textContent = sub;
  overlay.hidden = false;
}
function hideOverlay() { overlay.hidden = true; }

function cleanUpMedia() {
  OmEngine.cancelPending();
  state.audio?.dispose();
  state.audio = null;
  for (const m of state.list) {
    if (m.originalUrl) URL.revokeObjectURL(m.originalUrl);
    if (m.replacedUrl) URL.revokeObjectURL(m.replacedUrl);
  }
  for (const m of state.media.values()) {
    if (m.res.kind === 'video' && m.res.video) { m.res.video.pause(); m.res.video.removeAttribute('src'); m.res.video.load(); }
  }
  for (const u of state.objectUrls) URL.revokeObjectURL(u);
  state.objectUrls = [];
}

function guessType(name: string): string {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'gif') return 'image/gif';
  if (ext === 'svg') return 'image/svg+xml';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'mp4' || ext === 'm4v') return 'video/mp4';
  if (ext === 'webm') return 'video/webm';
  if (ext === 'mp3') return 'audio/mpeg';
  if (ext === 'm4a') return 'audio/mp4';
  if (ext === 'wav') return 'audio/wav';
  return 'application/octet-stream';
}

function kindOf(uri: string, decl: MediaDecl | undefined, hint?: string): MediaResource['kind'] {
  const t = (decl?.type || guessType(decl?.filename || uri)).toLowerCase();
  if (t.startsWith('image/')) return 'image';
  if (t.startsWith('video/')) return 'video';
  if (t.startsWith('audio/')) return 'audio';
  if (hint === 'image') return 'image';
  if (hint === 'video') return 'video';
  const ext = (decl?.filename || uri).toLowerCase().split('.').pop() ?? '';
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg'].includes(ext)) return 'image';
  if (['mp4', 'webm', 'mov', 'm4v'].includes(ext)) return 'video';
  if (['mp3', 'm4a', 'wav', 'ogg', 'aac'].includes(ext)) return 'audio';
  return 'unknown';
}

function baseName(path: string): string {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return cut >= 0 ? path.slice(cut + 1) : path;
}

function findEntry(entries: ZipEntries, uri: string, decl?: MediaDecl): string | undefined {
  const stripped = uri.replace(/^amproj:/, '');
  const candidates = [stripped, decl?.filename, mediaFilename(uri), baseName(stripped)].filter(Boolean) as string[];
  for (const c of candidates) if (entries.has(c)) return c;
  const wanted = new Set(candidates.map(baseName));
  for (const key of entries.keys()) {
    if (wanted.has(baseName(key))) return key;
  }
  return undefined;
}

async function decodeImage(bytes: Uint8Array, type: string): Promise<{ image: ImageBitmap | HTMLImageElement; width: number; height: number; url: string }> {
  const blob = new Blob([bytes as BlobPart], { type });
  const url = URL.createObjectURL(blob);
  try {
    const bmp = await createImageBitmap(blob);
    if (bmp.width > 0 && bmp.height > 0) return { image: bmp, width: bmp.width, height: bmp.height, url };
    bmp.close();
  } catch { }
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  try {
    await img.decode();
  } catch {
    URL.revokeObjectURL(url);
    throw new Error('Could not decode image');
  }
  return { image: img, width: img.naturalWidth || 300, height: img.naturalHeight || 300, url };
}

function makeThumb(image: ImageBitmap | HTMLImageElement, w: number, h: number): string {
  const size = 104;
  const c = document.createElement('canvas');
  c.width = size; c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) return '';
  const scale = Math.max(size / w, size / h);
  const dw = w * scale, dh = h * scale;
  ctx.drawImage(image, (size - dw) / 2, (size - dh) / 2, dw, dh);
  try { return c.toDataURL('image/jpeg', 0.72); } catch { return ''; }
}

function makeVideoThumb(video: HTMLVideoElement, w: number, h: number): string {
  try {
    const size = 104;
    const c = document.createElement('canvas');
    c.width = size; c.height = size;
    const ctx = c.getContext('2d');
    if (!ctx || !video.videoWidth || !video.videoHeight) return '';
    const scale = Math.max(size / (w || video.videoWidth), size / (h || video.videoHeight));
    const dw = (w || video.videoWidth) * scale, dh = (h || video.videoHeight) * scale;
    ctx.drawImage(video, (size - dw) / 2, (size - dh) / 2, dw, dh);
    return c.toDataURL('image/jpeg', 0.72);
  } catch { return ''; }
}

function waitForVideo(video: HTMLVideoElement, name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (video.readyState >= 2 && video.videoWidth > 0) return resolve();
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener('loadeddata', ok);
      video.removeEventListener('error', fail);
    };
    const ok = () => { if (settled) return; settled = true; cleanup(); resolve(); };
    const fail = () => { if (settled) return; settled = true; cleanup(); reject(new Error(`Could not decode ${name}`)); };
    const timer = window.setTimeout(() => { if (settled) return; settled = true; cleanup(); reject(new Error(`${name} took too long to load`)); }, 15000);
    video.addEventListener('loadeddata', ok);
    video.addEventListener('error', fail);
    video.load();
  });
}

async function hydrateFallbackMedia(media: Map<string, MediaEntry>) {
  await Promise.all([...media.values()].map(async (me) => {
    if (!me.originalBytes) return;
    try {
      const type = me.decl?.type || guessType(me.filename);
      if (me.kind === 'image' && !me.res.image) {
        const img = await decodeImage(me.originalBytes, type);
        state.objectUrls.push(img.url);
        me.originalUrl = img.url;
        const res: MediaResource = { uri: me.uri, kind: 'image', filename: me.filename, image: img.image, width: img.width, height: img.height, missing: false };
        me.originalRes = res; me.res = res;
        if (!me.thumb) { me.thumb = makeThumb(img.image, img.width, img.height); me.originalThumb = me.thumb; }
      } else if (me.kind === 'video' && !me.res.video) {
        const url = URL.createObjectURL(new Blob([me.originalBytes as BlobPart], { type }));
        state.objectUrls.push(url);
        const res = makeVideoResource(me.uri, me.filename, url);
        me.originalRes = res; me.res = res;
        if (res.video) {
          try { await waitForVideo(res.video, me.filename); } catch { }
          if (res.video.videoWidth) { res.width = res.video.videoWidth; res.height = res.video.videoHeight; }
          if (!me.thumb) { me.thumb = makeVideoThumb(res.video, res.width, res.height); me.originalThumb = me.thumb; }
        }
      }
    } catch (err) { console.warn('media fallback decode failed', me.uri, err); }
  }));
}

function makeVideoResource(uri: string, filename: string, url: string): MediaResource {
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  v.src = url;
  v.addEventListener('seeked', () => requestRender());
  v.addEventListener('loadeddata', () => requestRender());
  const res: MediaResource = { uri, kind: 'video', filename, video: v, width: 1280, height: 720, missing: false };
  v.addEventListener('loadedmetadata', () => {
    res.width = v.videoWidth || res.width;
    res.height = v.videoHeight || res.height;
  });
  return res;
}

let loadVersion = 0;
async function initProject(xmlText: string, entries: ZipEntries, xmlName: string, sourceLabel = '', expectedVersion?: number): Promise<boolean> {
  const myVersion = expectedVersion ?? ++loadVersion;
  const stale = () => myVersion !== loadVersion;
  showOverlay('Parsing project…');
  for (const timer of textPushTimers.values()) clearTimeout(timer);
  textPushTimers.clear();
  cleanUpMedia();
  pause();
  const scene = parseScene(xmlText);
  const useOm = /<scene\b[^>]*\b(?:amver|amplatform)=/i.test(xmlText);
  const uris = new Map<string, { decl?: MediaDecl; hint?: string; layerCount: number }>();
  for (const d of scene.media) uris.set(d.uri, { decl: d, layerCount: 0 });
  const allLayers = flattenLayers(scene);
  const textSeen = new Map<string, number>();
  const texts: TextEntry[] = [];
  let textOrdinal = 0;
  for (const l of allLayers) {
    if (l.tag !== 'text' || !l.text) continue;
    const occ = textSeen.get(l.id) || 0;
    textSeen.set(l.id, occ + 1);
    texts.push({ textIndex: textOrdinal++, id: l.id, occurrence: occ, layer: l, original: l.text.content, value: l.text.content, edited: false });
  }
  for (const l of allLayers) {
    if (l.fillImage) {
      const e = uris.get(l.fillImage) ?? { hint: 'image', layerCount: 0 };
      e.hint = 'image'; e.layerCount++; uris.set(l.fillImage, e);
    }
    if (l.fillVideo) {
      const e = uris.get(l.fillVideo) ?? { hint: 'video', layerCount: 0 };
      e.hint = 'video'; e.layerCount++; uris.set(l.fillVideo, e);
    }
  }

  const media = new Map<string, MediaEntry>();
  const tasks: Promise<void>[] = [];
  let done = 0;
  const total = uris.size;
  for (const [uri, info] of uris) {
    const decl = info.decl;
    const filename = decl?.filename || mediaFilename(uri);
    const kind = kindOf(uri, decl, info.hint);
    const entryName = findEntry(entries, uri, decl);
    const bytes = entryName ? entries.get(entryName) : undefined;
    const fallbackRes: MediaResource = { uri, kind, filename, width: decl?.width || 0, height: decl?.height || 0, missing: true };
    const me: MediaEntry = {
      uri, filename, decl, kind, entryName,
      originalRes: fallbackRes, res: fallbackRes,
      originalBytes: bytes ? bytes.slice() : undefined,
      replaced: false, layerCount: info.layerCount,
    };
    media.set(uri, me);
    if (!bytes || kind === 'audio' || kind === 'unknown') continue;
    tasks.push((async () => {
      try {
        if (kind === 'image') {
          const type = decl?.type || guessType(filename);
          if (useOm) {
            let thumb = '', w = decl?.width || 0, h = decl?.height || 0;
            try {
              const bmp = await createImageBitmap(new Blob([bytes as BlobPart], { type }), { resizeWidth: 160, resizeQuality: 'low' });
              w = bmp.width; h = bmp.height;
              thumb = makeThumb(bmp, w, h);
              bmp.close?.();
            } catch {
              const img = await decodeImage(bytes, type);
              state.objectUrls.push(img.url);
              me.originalUrl = img.url;
              w = img.width; h = img.height;
              thumb = makeThumb(img.image, w, h);
            }
            const res: MediaResource = { uri, kind: 'image', filename, width: w, height: h, missing: false };
            me.originalRes = res; me.res = res;
            me.thumb = thumb; me.originalThumb = thumb;
          } else {
            const img = await decodeImage(bytes, type);
            me.originalUrl = img.url;
            state.objectUrls.push(img.url);
            const res: MediaResource = { uri, kind: 'image', filename, image: img.image, width: img.width, height: img.height, missing: false };
            me.originalRes = res; me.res = res;
            me.thumb = makeThumb(img.image, img.width, img.height);
            me.originalThumb = me.thumb;
          }
        } else if (kind === 'video') {
          if (useOm) {
            const res: MediaResource = { uri, kind: 'video', filename, width: decl?.width || 0, height: decl?.height || 0, missing: false };
            me.originalRes = res; me.res = res;
          } else {
            const type = decl?.type || guessType(filename);
            const blob = new Blob([bytes as BlobPart], { type });
            const url = URL.createObjectURL(blob);
            state.objectUrls.push(url);
            const res = makeVideoResource(uri, filename, url);
            me.originalRes = res; me.res = res;
            if (res.video) {
              try { await waitForVideo(res.video, filename); } catch { }
              if (res.video.videoWidth) { res.width = res.video.videoWidth; res.height = res.video.videoHeight; }
              me.thumb = makeVideoThumb(res.video, res.width, res.height);
              me.originalThumb = me.thumb;
            }
          }
        }
      } catch (err) {
        console.warn('media decode failed', uri, err);
      } finally {
        done++;
        if (!stale()) showOverlay('Decoding media…', `${done} / ${total}`);
      }
    })());
  }
  await Promise.all(tasks);
  if (stale()) return false;
  state.scene = scene;
  state.entries = entries;
  state.xmlText = xmlText;
  state.xmlName = xmlName;
  state.media = media;
  state.list = [...media.values()].filter((m) => m.kind === 'image' || m.kind === 'video');
  state.texts = texts;
  state.time = 0;
  if (stale()) return false;
  const modelMap = new Map<string, ModelMesh>();
  const modelLayers = allLayers.filter((l) => l.tag === 'model' && l.modelSrc);
  if (modelLayers.length) {
    if (!stale()) showOverlay('Loading 3D models…');
    const normPath = (s: string) => s.replace(/\\/g, '/').replace(/\/+/g, '/');
    const openFor = (modelEntry: string): OpenEntry => {
      const slash = modelEntry.lastIndexOf('/');
      const dir = slash >= 0 ? modelEntry.slice(0, slash + 1) : '';
      return (rel: string) => {
        const clean = normPath(decodeURIComponent(rel)).replace(/^\//, '');
        if (entries.has(rel)) return entries.get(rel);
        if (entries.has(clean)) return entries.get(clean);
        if (entries.has(dir + clean)) return entries.get(dir + clean);
        const base = clean.split('/').pop()?.toLowerCase() || '';
        for (const [k, v] of entries) if (k.toLowerCase().endsWith('/' + base) || k.toLowerCase() === base) return v;
        return undefined;
      };
    };
    await Promise.all(modelLayers.map(async (l) => {
      const src = l.modelSrc;
      if (modelMap.has(src)) return;
      const decl = scene.media.find((m) => m.uri === src);
      let entry: string | undefined;
      if (entries.has(src)) entry = src;
      else if (decl) entry = findEntry(entries, src, decl);
      if (!entry) {
        const base = src.split(/[\\/]/).pop()?.toLowerCase() || '';
        entry = [...entries.keys()].find((k) => /\.(obj|gltf|glb)$/i.test(k) && (k.toLowerCase().endsWith('/' + base) || k.toLowerCase() === base));
      }
      if (!entry) return;
      const bytes = entries.get(entry);
      if (!bytes) return;
      try {
        const mesh = await parseModelFile(entry, bytes, openFor(entry));
        if (mesh.triangles.length) modelMap.set(src, mesh);
      } catch (err) {
        console.warn('model load failed', src, err);
      }
    }));
  }
  const lookup = { get: (uri: string) => media.get(uri)?.res, getModel: (uri: string) => modelMap.get(uri) };
  if (stale()) return false;
  const oldRenderer = state.renderer;
  let nextRenderer: CkRenderer | OmEngine | Renderer | null = null;
  let nextKind: State['rendererKind'] = 'Skia/WASM';
  if (useOm) {
    if (!stale()) showOverlay('Starting WebGL renderer…');
    try {
      nextRenderer = await OmEngine.create(canvas, canvasBox, xmlText, entries, xmlName);
      nextKind = 'WebGL GPU';
      document.body.removeAttribute('data-webgl-error');
    } catch (err) {
      canvas.style.display = '';
      document.body.setAttribute('data-webgl-error', String((err as Error)?.stack || err).slice(0, 1500));
      if (!stale()) { console.warn('WebGL engine unavailable, using CanvasKit', err); toast('WebGL preview unavailable, using Skia fallback', true); }
      nextRenderer = null;
    }
  }
  if (stale()) return false;
  if (!nextRenderer) {
    const effectsReady = prefetchSceneEffects(scene);
    await hydrateFallbackMedia(media);
    const ckEnv = await initCanvasKit();
    if (stale()) return false;
    nextKind = 'Skia/WASM';
    if (ckEnv) {
      try {
        for (const [name, data] of entries) {
          if (/\.(ttf|otf)$/i.test(name)) {
            const copy = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
            registerImportedFont(name, copy);
          }
        }
        await Promise.all([effectsReady, prefetchSceneFonts(scene), prefetchEffectImages(ckEnv.ck)]);
        if (stale()) return false;
        nextRenderer = new CkRenderer(canvas, scene, lookup, ckEnv);
        nextKind = 'Skia/WASM';
      } catch (err) {
        console.warn('CanvasKit renderer failed, using Canvas 2D', err);
        nextRenderer = new Renderer(canvas, scene, lookup);
        nextKind = 'Canvas 2D';
      }
    } else {
      nextRenderer = new Renderer(canvas, scene, lookup);
      nextKind = 'Canvas 2D';
    }
  }
  if (stale() || !nextRenderer) { try { nextRenderer?.dispose?.(); } catch { } return false; }
  const nextAudio = new AudioEngine(scene.layers, (src) => {
    const decl = scene.media.find((d) => d.uri === src);
    const entry = findEntry(entries, src, decl);
    const bytes = entry ? entries.get(entry) : undefined;
    if (bytes?.length) return { bytes, type: decl?.type || guessType(decl?.filename || src) };
    if (/^https?:\/\//i.test(src)) return { externalUrl: src };
    return undefined;
  });
  if (stale()) { try { nextRenderer.dispose?.(); } catch { } nextAudio.dispose(); return false; }
  const oldAudio = state.audio;
  if (nextRenderer instanceof OmEngine) nextRenderer.mount();
  state.renderer = nextRenderer;
  state.rendererKind = nextKind;
  state.audio = nextAudio;
  oldRenderer?.dispose?.();
  oldAudio?.dispose();
  nextAudio.sync(state.time, false, true);
  emptyState.classList.add('hidden');
  transport.hidden = false;
  exportBtn.disabled = false;
  exportMp4Btn.disabled = false;
  timeRange.max = String(Math.max(1, scene.totalTime));
  timeRange.value = '0';
  if (sourceLabel) linkInput.value = sourceLabel;

  renderMediaList();
  renderTextList();
  renderInfo();
  updateQualityUi();
  resizeCanvas();
  hideOverlay();
  return true;
}

function renderMediaList() {
  const images = state.list.filter((m) => m.kind === 'image');
  const videos = state.list.filter((m) => m.kind === 'video');
  mediaCount.textContent = String(images.length + videos.length);
  if (!state.scene) return;
  if (!state.list.length) {
    mediaHint.textContent = 'This project has no replaceable media.';
    mediaList.innerHTML = '';
    return;
  }
  mediaHint.textContent = videos.length && !images.length
    ? 'Drop a video onto a card or click Replace.'
    : videos.length
      ? 'Drop a photo or video onto a card or click Replace.'
      : 'Drop a photo onto a card or click Replace.';

  const card = (m: MediaEntry, idx: number) => {
    const isImage = m.kind === 'image';
    const missing = m.res.missing;
    const badge = m.replaced ? '<span class="badge ok">replaced</span>' : missing ? '<span class="badge miss">missing</span>' : '';
    const kindBadge = isImage ? '' : '<span class="badge vid">video</span>';
    const thumb = m.thumb ? `<img src="${m.thumb}" alt="" />` : `<span class="noimg">${isImage ? 'IMG' : 'VID'}</span>`;
    const layers = m.layerCount > 0 ? `${m.layerCount} layer${m.layerCount === 1 ? '' : 's'}` : (isImage ? 'asset' : '');
    const accept = isImage ? 'image/*' : 'video/*';
    const replaceBtn = `<label class="btn small">Replace<input type="file" accept="${accept}" data-replace="${idx}" data-kind="${m.kind}" hidden /></label><button class="btn small reset" data-reset="${idx}" type="button">Reset</button>`;
    return `<div class="media-card${m.replaced ? ' replaced' : ''}" data-media-kind="${m.kind}">
      <div class="thumb">${thumb}</div>
      <div class="meta">
        <div class="mname" title="${escapeAttr(m.res.filename || m.filename)}">${escapeHtml(m.replaced && m.replacedName ? m.replacedName : (m.res.filename || m.filename))}</div>
        <div class="msub">${layers ? `<span>${layers}</span>` : ''}${badge}${kindBadge}</div>
      </div>
      <div class="actions">${replaceBtn}</div>
    </div>`;
  };
  mediaList.innerHTML = images.map((m) => card(m, state.list.indexOf(m))).join('') + videos.map((m) => card(m, state.list.indexOf(m))).join('');
}

function renderTextList() {
  if (!state.scene) return;
  if (!state.texts.length) {
    textSection.hidden = true;
    textCount.textContent = '0';
    textList.innerHTML = '';
    return;
  }
  textSection.hidden = false;
  textCount.textContent = String(state.texts.length);
  textHint.textContent = 'Edit any text layer. Changes update the preview and exported project.';
  textList.innerHTML = state.texts.map((t, idx) => {
    const rawLabel = t.layer.label;
    const title = rawLabel && rawLabel !== t.id && rawLabel !== 'text' ? rawLabel : `Text ${idx + 1}`;
    return `<div class="text-card${t.edited ? ' edited' : ''}" data-text-card="${idx}">
      <div class="text-meta"><span class="tname" title="${escapeAttr(title)}">${escapeHtml(title)}</span><span class="badge ok text-edited">edited</span></div>
      <textarea class="text-input" data-text-edit="${idx}" rows="2" spellcheck="false" aria-label="Edit ${escapeAttr(title)}">${escapeHtml(t.value)}</textarea>
      <div class="text-actions"><button class="btn small reset" data-text-reset="${idx}" type="button">Reset</button></div>
    </div>`;
  }).join('');
}

const textPushTimers = new Map<number, number>();

function editedTextCount(): number {
  return state.texts.filter((t) => t.edited).length;
}

function hasProjectEdits(): boolean {
  return state.list.some((m) => m.replaced) || editedTextCount() > 0;
}

function pushTextToPreview(t: TextEntry) {
  if (state.renderer instanceof OmEngine) {
    void state.renderer.setText(t.id, t.occurrence, t.value).then(() => render()).catch((err) => console.warn('Live text update failed', err));
  } else {
    requestRender();
  }
}

function flushTextEdit(idx: number) {
  const timer = textPushTimers.get(idx);
  if (timer !== undefined) { clearTimeout(timer); textPushTimers.delete(idx); }
  const t = state.texts[idx];
  if (t) pushTextToPreview(t);
}

function updateTextCardState(idx: number) {
  const card = document.querySelector<HTMLElement>(`[data-text-card="${idx}"]`);
  if (card) card.classList.toggle('edited', !!state.texts[idx]?.edited);
}

function applyTextInput(idx: number, value: string, immediate = false) {
  const t = state.texts[idx];
  if (!t) return;
  t.value = value;
  t.edited = value !== t.original;
  if (t.layer.text) t.layer.text.content = value;
  updateTextCardState(idx);
  renderInfo();
  const prev = textPushTimers.get(idx);
  if (prev !== undefined) clearTimeout(prev);
  if (immediate) { flushTextEdit(idx); return; }
  textPushTimers.set(idx, window.setTimeout(() => { textPushTimers.delete(idx); pushTextToPreview(t); }, 160));
}

function resetText(idx: number) {
  const t = state.texts[idx];
  if (!t || !t.edited) return;
  const prev = textPushTimers.get(idx);
  if (prev !== undefined) { clearTimeout(prev); textPushTimers.delete(idx); }
  t.value = t.original;
  t.edited = false;
  if (t.layer.text) t.layer.text.content = t.original;
  const input = document.querySelector<HTMLTextAreaElement>(`[data-text-edit="${idx}"]`);
  if (input) input.value = t.original;
  updateTextCardState(idx);
  renderInfo();
  pushTextToPreview(t);
  toast('Restored original text');
}

function renderInfo() {
  const s = state.scene;
  if (!s) return;
  const unsupported = state.rendererKind === 'WebGL GPU' ? [] : sceneUnsupportedEffects(s);
  const dur = (s.totalTime / 1000).toFixed(2);
  const replaced = state.list.filter((m) => m.replaced).length;
  const textEdited = editedTextCount();
  const imgCount = state.list.filter((m) => m.kind === 'image').length;
  const vidCount = state.list.filter((m) => m.kind === 'video').length;
  const rows: [string, string][] = [
    ['Resolution', `${s.width} × ${s.height}`],
    ['Duration', `${dur}s @ ${s.fps} fps`],
    ['Layers', String(flattenLayers(s).filter((l) => !['audio', 'nullobj', 'camera', 'light'].includes(l.tag)).length)],
    ['Media', `${imgCount} image${imgCount === 1 ? '' : 's'}, ${vidCount} video${vidCount === 1 ? '' : 's'}`],
    ['Source', s.am.startsWith('com.alightcreative') ? 'Alight Motion' : (s.am || 'Unknown')],
    ['Renderer', state.rendererKind],
  ];
  const editParts: string[] = [];
  if (replaced) editParts.push(`${replaced} media replaced`);
  if (textEdited) editParts.push(`${textEdited} text${textEdited === 1 ? '' : 's'} edited`);
  if (editParts.length) rows.push(['Edited', editParts.join(', ')]);
  const unsupportedHtml = unsupported.length
    ? `<div class="chips">${unsupported.map((u) => `<span class="chip warn" title="Kept in export, skipped in preview">${escapeHtml(u.name)} ×${u.count}</span>`).join('')}</div>
       <p class="hint">Effects above stay in the exported XML. The web preview skips them.</p>`
    : `<div class="chips"><span class="chip ok">All effects previewed</span></div>`;
  const canExport = hasProjectEdits();
  const exportHint = !canExport
    ? 'Replace media or edit text to enable export.'
    : replaced && textEdited
      ? 'Media and text edits are included in the zip.'
      : replaced
        ? 'Replaced media is embedded in the zip. The XML is unchanged.'
        : 'Text edits are written to the project XML in the zip.';
  sceneInfo.innerHTML = `
    <div class="title">${escapeHtml(s.title)}</div>
    ${rows.map(([k, v]) => `<div class="row"><span class="k">${k}</span><span class="v">${escapeHtml(v)}</span></div>`).join('')}
    <h3>Effects</h3>
    ${unsupportedHtml}
    <div class="export-row">
      <button class="btn accent" id="exportBtn2" type="button" ${canExport ? '' : 'disabled'}>Export edited .zip</button>
      <span class="hint">${exportHint}</span>
    </div>`;
  const b = document.getElementById('exportBtn2');
  if (b) b.addEventListener('click', exportProject);
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}
function escapeAttr(s: string): string { return escapeHtml(s); }

function qualityLabel(q: number): string {
  return q === 0.25 ? 'Quarter' : q === 0.5 ? 'Half' : 'Full';
}

function updateQualityUi() {
  qualityRow.hidden = !state.scene;
  qualityRow.querySelectorAll<HTMLButtonElement>('[data-quality]').forEach((btn) => {
    const active = Math.abs(Number(btn.dataset.quality) - state.previewQuality) < 0.001;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
    btn.disabled = !state.scene;
  });
}

async function setPreviewQuality(value: number) {
  state.previewQuality = value === 0.5 || value === 0.25 ? value : 1;
  updateQualityUi();
  try { localStorage.setItem('oms_preview_quality', String(state.previewQuality)); } catch { }
  if (state.renderer instanceof OmEngine) {
    try { await state.renderer.setPreviewQuality(String(state.previewQuality)); } catch (err) { console.warn('Preview quality change failed', err); }
  } else {
    resizeCanvas();
  }
  render();
  toast(`Preview quality set to ${qualityLabel(state.previewQuality)}`);
}

function resizeCanvas() {
  const s = state.scene;
  if (!s || !state.renderer) return;
  const availW = Math.max(120, stageView.clientWidth - 24);
  const availH = Math.max(120, stageView.clientHeight - 24);
  const ratio = s.width / s.height;
  let w = availW, h = w / ratio;
  if (h > availH) { h = availH; w = h * ratio; }
  const cssW = `${Math.round(w)}px`, cssH = `${Math.round(h)}px`;
  const quality = state.renderer instanceof OmEngine ? 1 : state.previewQuality;
  const dpr = Math.min(2, window.devicePixelRatio || 1) * quality;
  const targetCW = Math.max(1, Math.round(w * dpr)), targetCH = Math.max(1, Math.round(h * dpr));
  if (canvasBox.style.width === cssW && canvasBox.style.height === cssH && canvas.width === targetCW && canvas.height === targetCH && ((state.renderer as any).readyForDraw?.() ?? true)) { render(); return; }
  canvasBox.style.width = cssW;
  canvasBox.style.height = cssH;
  state.renderer.resize(w, h, dpr);
  render();
}

function formatTime(ms: number): string {
  const t = Math.max(0, ms) / 1000;
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, '0')}`;
}

function requestRender() {
  if (!state.renderer || !state.scene) return;
  state.renderer.draw(state.time, state.playing);
}

function render() {
  if (!state.renderer || !state.scene) return;
  state.renderer.draw(state.time, state.playing);
  timeRange.value = String(Math.round(state.time));
  timeRange.style.setProperty('--progress', `${(state.time / Math.max(1, state.scene.totalTime)) * 100}%`);
  timeLabel.textContent = `${formatTime(state.time)} / ${formatTime(state.scene.totalTime)}`;
}

function tick(ts: number) {
  if (!state.playing || !state.scene) return;
  const dt = Math.min(100, ts - state.lastTs);
  state.lastTs = ts;
  state.time += dt;
  if (state.time >= state.scene.totalTime) {
    if (state.loop) state.time = state.time % Math.max(1, state.scene.totalTime);
    else { state.time = state.scene.totalTime; pause(); render(); return; }
  }
  state.audio?.sync(state.time, true);
  render();
  state.raf = requestAnimationFrame(tick);
}

function play() {
  if (!state.scene) return;
  if (state.time >= state.scene.totalTime) state.time = 0;
  state.playing = true;
  playBtn.classList.toggle('playing', true);
  playBtn.setAttribute('aria-label', 'Pause');
  playBtn.title = 'Pause';
  state.audio?.sync(state.time, true);
  state.lastTs = performance.now();
  state.raf = requestAnimationFrame(tick);
}
function pause() {
  state.playing = false;
  playBtn.classList.toggle('playing', false);
  playBtn.setAttribute('aria-label', 'Play');
  playBtn.title = 'Play';
  cancelAnimationFrame(state.raf);
  state.audio?.sync(state.time, false);
}
function togglePlay() { if (state.playing) { pause(); render(); } else play(); }

async function replaceMedia(idx: number, file: File) {
  const me = state.list[idx];
  if (!me) return;
  const kind = me.kind;
  try {
    if (kind === 'image') {
      if (!file.type.startsWith('image/') && !/\.(png|jpe?g|webp|gif|svg|bmp)$/i.test(file.name)) throw new Error('Choose an image file');
      showOverlay('Processing image…', file.name);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const type = file.type || guessType(file.name);
      const img = await decodeImage(bytes, type);
      state.objectUrls.push(img.url);
      if (me.replacedUrl) { URL.revokeObjectURL(me.replacedUrl); me.replacedUrl = undefined; }
      me.res = { uri: me.uri, kind: 'image', filename: file.name, image: img.image, width: img.width, height: img.height, missing: false };
      me.replaced = true;
      me.replacedBytes = bytes;
      me.replacedName = file.name;
      me.replacedType = type;
      me.replacedUrl = img.url;
      me.thumb = makeThumb(img.image, img.width, img.height);
      if (state.renderer instanceof OmEngine) {
        try { await state.renderer.setMediaBytes(me.uri, me.replacedBytes, me.replacedType); } catch (err) { console.warn('Live media swap failed', err); }
      }
      renderMediaList();
      renderInfo();
      render();
      hideOverlay();
      toast(`Replaced with ${file.name}`);
      return;
    }
    if (kind === 'video') {
      const type = file.type || guessType(file.name);
      if (!type.startsWith('video/') && !/\.(mp4|m4v|webm|mov)$/i.test(file.name)) throw new Error('Choose a video file');
      showOverlay('Processing video…', file.name);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
      state.objectUrls.push(url);
      const res = makeVideoResource(me.uri, file.name, url);
      await waitForVideo(res.video!, file.name);
      res.width = res.video!.videoWidth || res.width;
      res.height = res.video!.videoHeight || res.height;
      if (me.replacedUrl) {
        try { me.res.video?.pause(); me.res.video?.removeAttribute('src'); me.res.video?.load(); } catch { }
        URL.revokeObjectURL(me.replacedUrl);
      }
      me.res = res;
      me.replaced = true;
      me.replacedBytes = bytes;
      me.replacedName = file.name;
      me.replacedType = type;
      me.replacedUrl = url;
      me.thumb = makeVideoThumb(res.video!, res.width, res.height);
      if (state.renderer instanceof OmEngine) {
        try { await state.renderer.setMediaBytes(me.uri, me.replacedBytes, me.replacedType); } catch (err) { console.warn('Live video swap failed', err); }
      }
      renderMediaList();
      renderInfo();
      render();
      hideOverlay();
      toast(`Replaced with ${file.name}`);
    }
  } catch (err) {
    hideOverlay();
    toast(`Could not use that ${kind === 'video' ? 'video' : 'image'}: ${(err as Error).message}`, true);
  }
}

function resetMedia(idx: number) {
  const me = state.list[idx];
  if (!me || !me.replaced) return;
  if (me.replacedUrl) {
    try { me.res.video?.pause(); me.res.video?.removeAttribute('src'); me.res.video?.load(); } catch { }
    URL.revokeObjectURL(me.replacedUrl);
    me.replacedUrl = undefined;
  }
  me.res = me.originalRes;
  me.thumb = me.originalThumb;
  me.replaced = false;
  me.replacedBytes = undefined;
  me.replacedName = undefined;
  me.replacedType = undefined;
  if (state.renderer instanceof OmEngine && me.originalBytes) {
    const bytes = me.originalBytes;
    const type = me.decl?.type || guessType(me.filename);
    void state.renderer.setMediaBytes(me.uri, bytes, type).then(() => render()).catch(() => {});
  }
  renderMediaList();
  renderInfo();
  render();
  toast(me.kind === 'video' ? 'Restored original video' : 'Restored original image');
}

function sanitizeName(name: string): string {
  return name.replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '') || 'project';
}

async function sha1Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-1', bytes as unknown as BufferSource);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
}

function currentAudioSourceInfo(src: string): AudioSourceInfo | undefined {
  const scene = state.scene, entries = state.entries;
  if (!scene || !entries) return undefined;
  const decl = scene.media.find((d) => d.uri === src);
  const entry = findEntry(entries, src, decl);
  const bytes = entry ? entries.get(entry) : undefined;
  if (bytes?.length) return { bytes, type: decl?.type || guessType(decl?.filename || src) };
  if (/^https?:\/\//i.test(src)) return { externalUrl: src };
  return undefined;
}

let mp4CancelSignal: { cancelled: boolean } | null = null;
let mp4Exporting = false;

function openMp4Dialog() {
  const scene = state.scene;
  if (!scene || mp4Exporting) return;
  pause();
  const dialog = $('mp4Dialog') as HTMLDialogElement;
  const sizeSel = $('mp4Size') as HTMLSelectElement;
  sizeSel.innerHTML = '';
  const scales = [1, 0.75, 0.5];
  const seen = new Set<string>();
  for (const s of scales) {
    let w = Math.round((scene.width * s) / 2) * 2, h = Math.round((scene.height * s) / 2) * 2;
    const cap = 1920 / Math.max(w, h);
    if (cap < 1) { w = Math.max(2, Math.floor((w * cap) / 2) * 2); h = Math.max(2, Math.floor((h * cap) / 2) * 2); }
    const key = w + 'x' + h;
    if (seen.has(key) || w < 2 || h < 2) continue;
    seen.add(key);
    const opt = document.createElement('option');
    opt.value = key;
    opt.textContent = `${w} × ${h}${s === 1 ? ' (full size)' : ''}`;
    sizeSel.appendChild(opt);
  }
  const fpsSel = $('mp4Fps') as HTMLSelectElement;
  const projFps = Math.min(60, Math.max(24, Math.round(scene.fps)));
  const fpsList = [...new Set([30, projFps])].sort((a, b) => a - b);
  fpsSel.innerHTML = fpsList.map(f => `<option value="${f}">${f} fps${f === 30 ? ' (faster)' : ''}</option>`).join('');
  fpsSel.value = '30';
  const hasAudio = scene.layers.some(l => l.tag === 'audio' && l.audioSrc);
  const audioCb = $('mp4Audio') as HTMLInputElement;
  audioCb.checked = hasAudio;
  audioCb.disabled = !hasAudio;
  ($('mp4Options') as HTMLElement).hidden = false;
  ($('mp4ProgressBox') as HTMLElement).hidden = true;
  ($('mp4ProgressBar') as HTMLProgressElement).value = 0;
  $('mp4ProgressText').textContent = 'Preparing...';
  $('mp4Hint').textContent = 'Exports the full timeline frame by frame with audio. Long videos can take a few minutes on slow GPUs.';
  dialog.showModal();
}

async function runMp4Export() {
  if (mp4Exporting || !state.scene || !state.renderer) return;
  const scene = state.scene;
  const sizeVal = ($('mp4Size') as HTMLSelectElement).value.split('x').map(Number);
  const w = Math.max(2, sizeVal[0] || scene.width), h = Math.max(2, sizeVal[1] || scene.height);
  const fps = Number(($('mp4Fps') as HTMLSelectElement).value) || 30;
  const includeAudio = ($('mp4Audio') as HTMLInputElement).checked;

  mp4Exporting = true;
  const cancelSignal = { cancelled: false };
  mp4CancelSignal = cancelSignal;
  ($('mp4Options') as HTMLElement).hidden = true;
  ($('mp4ProgressBox') as HTMLElement).hidden = false;
  const bar = $('mp4ProgressBar') as HTMLProgressElement;
  const text = $('mp4ProgressText');
  bar.value = 0;

  pause();
  const savedTime = state.time;
  exportBtn.disabled = true;
  exportMp4Btn.disabled = true;

  let localCanvas: HTMLCanvasElement | null = null;
  const renderFrame = async (ms: number, fw: number, fh: number): Promise<Uint8Array> => {
    state.time = ms;
    if (state.renderer instanceof OmEngine) {
      return await state.renderer.captureRaw(ms, fw, fh);
    }
    state.renderer!.draw(ms, false);
    if (!localCanvas) localCanvas = document.createElement('canvas');
    localCanvas.width = fw; localCanvas.height = fh;
    const c = localCanvas.getContext('2d', { willReadFrequently: true })!;
    c.drawImage(canvas, 0, 0, fw, fh);
    return new Uint8Array(c.getImageData(0, 0, fw, fh).data.buffer.slice(0));
  };

  try {
    const result = await exportMp4({
      width: w,
      height: h,
      fps,
      durationMs: scene.totalTime,
      includeAudio,
      renderFrame,
      prepareAudio: async () => {
        const decoded = await decodeAudioTracksForExport(scene.layers.filter(l => l.tag === 'audio'), currentAudioSourceInfo);
        if (!decoded.length) return null;
        return mixPcmTracks(decoded, scene.totalTime, 48000);
      },
      onProgress: (frac, label) => {
        bar.value = Math.round(frac * 100);
        text.textContent = label;
      },
      cancelSignal,
    });
    const blob = result.blob;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${sanitizeName(scene.title)}.mp4`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    ($('mp4Dialog') as HTMLDialogElement).close();
    const mb = (blob.size / (1024 * 1024)).toFixed(1);
    toast(`Exported MP4 (${mb} MB, ${result.frames} frames${result.audioCodec === 'none' ? ', no audio' : ''})`);
  } catch (err) {
    if (err instanceof ExportCancelledError) {
      toast('MP4 export cancelled');
      ($('mp4Dialog') as HTMLDialogElement).close();
    } else {
      ($('mp4Options') as HTMLElement).hidden = false;
      ($('mp4ProgressBox') as HTMLElement).hidden = true;
      $('mp4Hint').textContent = 'Export failed: ' + String((err as Error)?.message || err);
      toast('MP4 export failed: ' + String((err as Error)?.message || err), true);
    }
  } finally {
    mp4Exporting = false;
    mp4CancelSignal = null;
    exportBtn.disabled = !state.scene;
    exportMp4Btn.disabled = !state.scene;
    state.time = savedTime;
    render();
  }
}

async function exportProject() {
  if (!state.scene || !state.entries) return;
  try {
    showOverlay('Building edited package…');
    const entries: ZipEntries = new Map();
    for (const [k, v] of state.entries) entries.set(k, v);
    const replacedNames: { oldName: string; newName: string; bytes: Uint8Array }[] = [];
    let editedXml = state.xmlText;
    for (const t of state.texts) {
      if (!t.edited) continue;
      editedXml = replaceTextContent(editedXml, t.textIndex, t.value);
    }
    if (editedXml !== state.xmlText) {
      const xmlBytes = new TextEncoder().encode(editedXml);
      entries.set(state.xmlName, xmlBytes);
      replacedNames.push({ oldName: state.xmlName, newName: state.xmlName, bytes: xmlBytes });
    }
    for (const m of state.list) {
      if (!m.replaced || !m.replacedBytes) continue;
      const target = m.entryName || m.decl?.filename || mediaFilename(m.uri);
      entries.set(target, m.replacedBytes);
      replacedNames.push({ oldName: target, newName: target, bytes: m.replacedBytes });
    }
    // Refresh SHA-1 hashes in manifest.txt when present so Alight Motion accepts the package.
    if (entries.has('manifest.txt') && replacedNames.length) {
      const text = new TextDecoder().decode(entries.get('manifest.txt'));
      const lines = text.split(/\r?\n/);
      const hashBy = new Map<string, string>();
      for (const r of replacedNames) hashBy.set(baseName(r.newName), await sha1Hex(r.bytes));
      const updated = lines.map((line) => {
        const i = line.indexOf(':');
        if (i < 0) return line;
        const name = line.slice(i + 1);
        const h = hashBy.get(name) ?? hashBy.get(baseName(name));
        return h ? `${h}:${name}` : line;
      }).join('\n');
      entries.set('manifest.txt', new TextEncoder().encode(updated));
    }
    const zip = writeZip(entries);
    const blob = new Blob([zip as BlobPart], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${sanitizeName(state.scene.title)}-edited.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    hideOverlay();
    toast('Exported edited project package');
  } catch (err) {
    hideOverlay();
    toast(`Export failed: ${(err as Error).message}`, true);
  }
}

async function loadZipBuffer(buf: ArrayBuffer, label = '', expectedVersion?: number): Promise<boolean> {
  const myVersion = expectedVersion ?? ++loadVersion;
  try {
    showOverlay('Unpacking project…');
    const entries = await readZip(buf);
    if (myVersion !== loadVersion) return false;
    let xmlName: string | undefined;
    const td = new TextDecoder();
    for (const [name, data] of entries) {
      if (!/\.xml$/i.test(name) || data.length > 8 * 1024 * 1024) continue;
      const head = td.decode(data.subarray(0, Math.min(data.length, 600)));
      if (head.includes('<scene')) { xmlName = name; break; }
    }
    if (!xmlName) throw new Error('No project XML with a <scene> element found in the archive');
    const xmlText = td.decode(entries.get(xmlName)!);
    return await initProject(xmlText, entries, xmlName, label, myVersion);
  } catch (err) {
    if (myVersion === loadVersion) { console.error('Load failed', err); hideOverlay(); toast((err as Error).message, true); }
    return false;
  }
}

async function loadXmlText(text: string, name = 'project.xml', label = '') {
  const myVersion = ++loadVersion;
  try {
    showOverlay('Parsing XML…');
    const entries: ZipEntries = new Map();
    entries.set(name, new TextEncoder().encode(text));
    await initProject(text, entries, name, label, myVersion);
  } catch (err) {
    if (myVersion === loadVersion) { console.error('Load failed', err); hideOverlay(); toast((err as Error).message, true); }
  }
}

async function loadFromUrl(raw: string) {
  const url = raw.trim();
  if (!url) return;
  const myVersion = ++loadVersion;
  try {
    showOverlay('Fetching project link…', url);
    const res = await fetch(`/api/resolve?url=${encodeURIComponent(url)}`);
    if (!res.ok) {
      const msg = await res.text().catch(() => '');
      throw new Error(msg || `Request failed (${res.status})`);
    }
    const buf = await res.arrayBuffer();
    if (myVersion !== loadVersion) return;
    const ok = await loadZipBuffer(buf, url, myVersion);
    if (!ok || myVersion !== loadVersion) return;
    const u = new URL(location.href);
    u.searchParams.set('url', url);
    history.replaceState(null, '', u.toString());
  } catch (err) {
    if (myVersion === loadVersion) { console.error('Load failed', err); hideOverlay(); toast(`Could not load link: ${(err as Error).message}`, true); }
  }
}

function svgPlaceholder(label: string, c1: string, c2: string): Uint8Array {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1000" viewBox="0 0 800 1000">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs>
  <rect width="800" height="1000" fill="url(#g)"/>
  <circle cx="400" cy="420" r="150" fill="rgba(255,255,255,.22)"/>
  <path d="M240 640 L360 500 L450 590 L530 520 L620 640 Z" fill="rgba(255,255,255,.35)"/>
  <text x="400" y="860" text-anchor="middle" font-family="system-ui,sans-serif" font-size="64" font-weight="800" fill="rgba(255,255,255,.9)">${label}</text>
</svg>`;
  return new TextEncoder().encode(svg);
}

async function loadDemo() {
  const xml = `<?xml version='1.0' encoding='UTF-8' ?>
<scene title="Demo Template" width="1080" height="1080" exportWidth="1080" exportHeight="1080" bgcolor="#ff0b0d14" totalTime="4000" fps="30" am="com.alightcreative.motion/5.0" amver="1001615">
  <media uri="amproj:photo-a.svg" filename="photo-a.svg" type="image/svg+xml" />
  <media uri="amproj:photo-b.svg" filename="photo-b.svg" type="image/svg+xml" />
  <shape id="1" label="Background" startTime="0" endTime="4000" fillType="color" s=".rect">
    <transform><location value="540,540,0" /></transform>
    <fillColor value="#ff10131f" />
    <property name="size" type="vec2" value="1080,1080" />
  </shape>
  <shape id="2" label="Glow" startTime="0" endTime="4000" fillType="color" s=".ellipse">
    <transform>
      <location><kf t="0" v="230,260,0" /><kf t="0.5" v="820,340,0" e="cubicBezier 0.42 0.0 0.58 1.0" /><kf t="1" v="260,780,0" e="cubicBezier 0.42 0.0 0.58 1.0" /></location>
      <scale><kf t="0" v="1,1" /><kf t="0.5" v="1.25,1.25" e="cubicBezier 0.42 0.0 0.58 1.0" /><kf t="1" v="1,1" /></scale>
    </transform>
    <fillColor><kf t="0" v="#ff6c5ce7" /><kf t="0.5" v="#ffff5ca8" e="cubicBezier 0.42 0.0 0.58 1.0" /><kf t="1" v="#ff22d3ee" /></fillColor>
    <property name="size" type="vec2" value="460,460" />
  </shape>
  <shape id="3" label="Photo A" startTime="0" endTime="4000" fillType="media" fillImage="amproj:photo-a.svg" mediaFillMode="fill" s=".rect">
    <transform>
      <location value="330,560,0" />
      <rotation value="-7" />
      <scale><kf t="0" v="0.86,0.86" /><kf t="0.18" v="1,1" e="cubicBezier 0.34 1.56 0.64 1" /></scale>
    </transform>
    <property name="size" type="vec2" value="420,520" />
  </shape>
  <shape id="4" label="Photo B" startTime="0" endTime="4000" fillType="media" fillImage="amproj:photo-b.svg" mediaFillMode="fill" s=".ellipse">
    <transform>
      <location value="780,580,0" />
      <rotation value="6" />
      <scale><kf t="0" v="0.86,0.86" /><kf t="0.22" v="1,1" e="cubicBezier 0.34 1.56 0.64 1" /></scale>
    </transform>
    <property name="size" type="vec2" value="320,320" />
  </shape>
  <text id="5" label="Title" startTime="0" endTime="4000" fillType="color" size="78" font="googlefonts?name=Inter&amp;weight=800" wrapWidth="900" align="center">
    <transform>
      <location value="540,930,0" />
      <scale><kf t="0" v="0.6,0.6" /><kf t="0.25" v="1,1" e="elastic 0.6 0.5 0.5" /></scale>
    </transform>
    <fillColor value="#fff6f4ff" />
    <content>YOUR TITLE HERE</content>
  </text>
  <text id="6" label="Subtitle" startTime="0" endTime="4000" fillType="color" size="28" font="googlefonts?name=Inter&amp;weight=500" wrapWidth="900" align="center">
    <transform><location value="540,1000,0" /></transform>
    <fillColor value="#ff98a2ba" />
    <content>Replace a photo from the Media panel</content>
  </text>
</scene>`;
  const entries: ZipEntries = new Map();
  entries.set('project.xml', new TextEncoder().encode(xml));
  entries.set('photo-a.svg', svgPlaceholder('PHOTO A', '#6c5ce7', '#3b82f6'));
  entries.set('photo-b.svg', svgPlaceholder('PHOTO B', '#ff5ca8', '#f97316'));
  linkInput.value = '';
  return initProject(xml, entries, 'project.xml');
}

function wireEvents() {
  $('linkForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = linkInput.value.trim();
    if (v) loadFromUrl(v);
  });
  $('fileInput').addEventListener('change', async (e) => {
    const input = e.target as HTMLInputElement;
    const f = input.files?.[0];
    if (!f) return;
    input.value = '';
    if (/\.xml$/i.test(f.name) || f.type.includes('xml')) await loadXmlText(await f.text(), f.name);
    else await loadZipBuffer(await f.arrayBuffer(), '');
  });
  $('demoBtn').addEventListener('click', () => { history.replaceState(null, '', location.pathname); loadDemo(); });
  exportBtn.addEventListener('click', exportProject);
  exportMp4Btn.addEventListener('click', openMp4Dialog);
  $('mp4StartBtn').addEventListener('click', () => { void runMp4Export(); });
  $('mp4CloseBtn').addEventListener('click', () => { if (!mp4Exporting) ($('mp4Dialog') as HTMLDialogElement).close(); });
  $('mp4CancelBtn').addEventListener('click', () => { if (mp4CancelSignal) mp4CancelSignal.cancelled = true; });
  ($('mp4Dialog') as HTMLDialogElement).addEventListener('cancel', (e) => {
    if (mp4Exporting) { e.preventDefault(); if (mp4CancelSignal) mp4CancelSignal.cancelled = true; }
  });
  mediaList.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.matches('input[data-replace]') && t.files?.[0]) {
      replaceMedia(Number(t.dataset.replace), t.files[0]);
    }
  });
  mediaList.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest('[data-reset]') as HTMLElement | null;
    if (t) resetMedia(Number(t.dataset.reset));
  });
  textList.addEventListener('input', (e) => {
    const t = e.target as HTMLTextAreaElement;
    if (t.matches('textarea[data-text-edit]')) applyTextInput(Number(t.dataset.textEdit), t.value);
  });
  textList.addEventListener('change', (e) => {
    const t = e.target as HTMLTextAreaElement;
    if (t.matches('textarea[data-text-edit]')) applyTextInput(Number(t.dataset.textEdit), t.value, true);
  });
  textList.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest('[data-text-reset]') as HTMLElement | null;
    if (t) resetText(Number(t.dataset.textReset));
  });
  qualityRow.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest('[data-quality]') as HTMLButtonElement | null;
    if (btn && !btn.disabled) void setPreviewQuality(Number(btn.dataset.quality));
  });
  mediaList.addEventListener('dragover', (e) => {
    document.body.classList.remove('dragging');
    const cardEl = (e.target as HTMLElement).closest('.media-card') as HTMLElement | null;
    mediaList.querySelectorAll('.media-card.drop-target').forEach((el) => { if (el !== cardEl) el.classList.remove('drop-target'); });
    if (cardEl && cardEl.querySelector('input[data-replace]')) {
      e.preventDefault();
      cardEl.classList.add('drop-target');
    }
  });
  mediaList.addEventListener('dragleave', (e) => {
    const cardEl = (e.target as HTMLElement).closest('.media-card') as HTMLElement | null;
    if (cardEl && !cardEl.contains(e.relatedTarget as Node | null)) cardEl.classList.remove('drop-target');
  });
  mediaList.addEventListener('drop', (e) => {
    const cardEl = (e.target as HTMLElement).closest('.media-card') as HTMLElement | null;
    mediaList.querySelectorAll('.drop-target').forEach((el) => el.classList.remove('drop-target'));
    document.body.classList.remove('dragging');
    const f = e.dataTransfer?.files?.[0];
    if (!cardEl || !f) return;
    if (/\.(zip|xml)$/i.test(f.name) || f.type.includes('xml') || f.type === 'application/zip') return;
    e.preventDefault();
    e.stopPropagation();
    const input = cardEl.querySelector<HTMLInputElement>('input[data-replace]');
    if (!input) { toast('Only media cards can be replaced'); return; }
    const kind = input.dataset.kind || cardEl.dataset.mediaKind || 'image';
    if (kind === 'video') {
      if (!f.type.startsWith('video/') && !/\.(mp4|m4v|webm|mov)$/i.test(f.name)) {
        toast('Drop a video file onto a video card', true);
        return;
      }
    } else if (!f.type.startsWith('image/') && !/\.(png|jpe?g|webp|gif|svg|bmp)$/i.test(f.name)) {
      toast('Drop a photo file onto an image card', true);
      return;
    }
    void replaceMedia(Number(input.dataset.replace), f);
  });
  playBtn.addEventListener('click', togglePlay);
  $('prevFrame').addEventListener('click', () => stepFrame(-1));
  $('nextFrame').addEventListener('click', () => stepFrame(1));
  loopBtn.addEventListener('click', () => {
    state.loop = !state.loop;
    loopBtn.classList.toggle('active', state.loop);
    loopBtn.setAttribute('aria-pressed', String(state.loop));
  });
  loopBtn.classList.toggle('active', state.loop);
  loopBtn.setAttribute('aria-pressed', String(state.loop));
  timeRange.addEventListener('input', () => {
    if (!state.scene) return;
    state.time = Number(timeRange.value);
    state.audio?.sync(state.time, state.playing, true);
    render();
  });
  window.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open]')) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if (e.code === 'Space' && t && (t.tagName === 'BUTTON' || t.tagName === 'SUMMARY')) return;
    if (!state.scene) return;
    if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
    else if (e.code === 'ArrowLeft') { e.preventDefault(); stepFrame(-1); }
    else if (e.code === 'ArrowRight') { e.preventDefault(); stepFrame(1); }
  });
  new ResizeObserver(() => resizeCanvas()).observe(stageView);
  window.addEventListener('dragover', (e) => {
    e.preventDefault();
    const overMedia = (e.target as HTMLElement | null)?.closest?.('.media-panel');
    document.body.classList.toggle('dragging', !overMedia);
  });
  window.addEventListener('dragleave', (e) => { if (e.relatedTarget === null) document.body.classList.remove('dragging'); });
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    document.body.classList.remove('dragging');
    mediaList.querySelectorAll('.drop-target').forEach((el) => el.classList.remove('drop-target'));
    const f = e.dataTransfer?.files?.[0];
    if (!f) return;
    if (/\.xml$/i.test(f.name) || f.type.includes('xml')) { await loadXmlText(await f.text(), f.name); return; }
    if (!/\.zip$/i.test(f.name) && f.type !== 'application/zip') { toast('Drop a .zip or .xml project file'); return; }
    await loadZipBuffer(await f.arrayBuffer(), '');
  });
}

function stepFrame(dir: number) {
  if (!state.scene) return;
  pause();
  const frame = 1000 / state.scene.fps;
  state.time = Math.max(0, Math.min(state.scene.totalTime, state.time + dir * frame));
  render();
}

async function boot() {
  showOverlay('Loading project…');
  wireEvents();
  try {
    await initEasing('/easing.wasm');
  } catch (err) {
    console.warn('easing wasm unavailable, using linear easing', err);
  }
  const u = new URL(location.href);
  const linked = u.searchParams.get('url');
  if (linked) {
    linkInput.value = linked;
    loadFromUrl(linked);
  } else {
    await loadDemo();
  }
}

let compareCaptureCanvas: HTMLCanvasElement | null = null;
window.addEventListener('message', (ev) => {
  if (ev.origin !== location.origin) return;
  const d = ev.data;
  if (!d || typeof d !== 'object' || d.ciesMsg !== 1 || !ev.source) return;
  const source = ev.source as WindowProxy;
  const reply = (payload: Record<string, unknown>) => {
    try { source.postMessage({ ciesReply: 1, reqId: d.reqId, ...payload }, location.origin); } catch {}
  };
  if (d.op === 'loadZip') {
    const buf = d.buf as ArrayBuffer;
    loadZipBuffer(buf, '').then(ok => reply({ ok }), err => reply({ ok: false, error: String((err as Error)?.message || err) }));
  } else if (d.op === 'loadXml') {
    loadXmlText(String(d.text || ''), String(d.name || 'project.xml')).then(() => reply({ ok: true }), err => reply({ ok: false, error: String((err as Error)?.message || err) }));
  } else if (d.op === 'capture') {
    void (async () => {
      try {
        pause();
        const ms = Number(d.ms) || 0;
        state.time = ms;
        const w = Number(d.w) || 540, h = Number(d.h) || 540;
        if (state.renderer instanceof OmEngine) {
          const png = await state.renderer.capturePng(ms, w, h);
          reply({ ok: true, png, kind: state.rendererKind });
          return;
        }
        render();
        const src = document.getElementById('canvas') as HTMLCanvasElement;
        if (!compareCaptureCanvas) compareCaptureCanvas = document.createElement('canvas');
        compareCaptureCanvas.width = w; compareCaptureCanvas.height = h;
        const c = compareCaptureCanvas.getContext('2d')!;
        c.setTransform(1, 0, 0, 1, 0, 0);
        c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
        c.clearRect(0, 0, w, h);
        if (src && src.width > 0 && src.height > 0) c.drawImage(src, 0, 0, w, h);
        reply({ ok: true, png: compareCaptureCanvas.toDataURL('image/png'), kind: state.rendererKind });
      } catch (err) {
        reply({ ok: false, error: String((err as Error)?.message || err), stack: String((err as Error)?.stack || '').slice(0, 800) });
      }
    })();
  }
});

boot();
