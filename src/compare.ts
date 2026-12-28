import { readZip, type ZipEntries } from './zip';
import { prepareReference, type RefPrepared } from './refrender';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const refCanvas = $<HTMLCanvasElement>('refCanvas'), siteCanvas = $<HTMLCanvasElement>('siteCanvas'), diffCanvas = $<HTMLCanvasElement>('diffCanvas');
const refCtx = refCanvas.getContext('2d', { willReadFrequently: true })!;
const siteCtx = siteCanvas.getContext('2d', { willReadFrequently: true })!;
const diffCtx = diffCanvas.getContext('2d', { willReadFrequently: true })!;
const mapCanvas = document.createElement('canvas');
mapCanvas.width = refCanvas.width; mapCanvas.height = refCanvas.height;
const mapCtx = mapCanvas.getContext('2d', { willReadFrequently: true })!;
const frame = $<HTMLIFrameElement>('siteApp');
const siteImg = new Image();
let diffImgData: ImageData | null = null;

interface LayerRow { id: string; label: string; tag: string; status: string; ownedPx: number; refNonBg: number; siteNonBg: number; match: number; box: string; }
interface CompareResult { rows: LayerRow[]; counts: Record<string, number>; meanDiff: number; }

let ref: RefPrepared | null = null;
let currentTime = 950;
let lastRows: LayerRow[] = [];
let playing = false;
let renderQueue: Promise<unknown> = Promise.resolve();

function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const p = renderQueue.then(fn, fn);
  renderQueue = p.catch(() => {});
  return p;
}

function statusMsg(s: string, err = false, detail?: unknown) {
  const el = $('compareStatus');
  el.textContent = s;
  el.className = err ? 'err' : '';
  if (detail !== undefined) el.setAttribute('data-error-stack', String((detail as Error)?.stack || detail));
  else el.removeAttribute('data-error-stack');
}

function decodeImageBytes(bytes: Uint8Array, name: string): Promise<ImageBitmap> {
  return createImageBitmap(new Blob([bytes as BlobPart], { type: /\.png$/i.test(name) ? 'image/png' : /\.webp$/i.test(name) ? 'image/webp' : 'image/jpeg' }));
}

function xmlFromEntries(entries: ZipEntries): { xmlText: string; xmlName: string } {
  const td = new TextDecoder();
  for (const [name, data] of entries) {
    if (!/\.xml$/i.test(name) || data.length > 8 * 1024 * 1024) continue;
    if (td.decode(data.subarray(0, Math.min(600, data.length))).includes('<scene')) return { xmlText: td.decode(data), xmlName: name };
  }
  throw new Error('No <scene> XML found in archive');
}

async function buildReference(xmlText: string, entries: ZipEntries) {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const images = new Map<string, ImageBitmap>();
  const entryByBase = new Map<string, Uint8Array>();
  for (const [n, d] of entries) {
    if (!/\.(png|jpe?g|webp)$/i.test(n)) continue;
    entryByBase.set(n.split('/').pop() || n, d);
  }
  for (const [n, d] of entries) {
    if (!/\.(png|jpe?g|webp)$/i.test(n)) continue;
    const bmp = await decodeImageBytes(d, n).catch(() => null);
    if (bmp) images.set('amproj:' + (n.split('/').pop() || n), bmp);
  }
  for (const m of Array.from(doc.querySelectorAll('media'))) {
    const uri = m.getAttribute('uri') || '';
    if (!uri || images.has(uri)) continue;
    const fn = m.getAttribute('filename') || uri.replace(/^amproj:/, '').split('/').pop() || '';
    const data = entries.get(fn) || entryByBase.get(fn);
    if (data) {
      const bmp = await decodeImageBytes(data, fn).catch(() => null);
      if (bmp) images.set(uri, bmp);
    }
  }
  ref = await prepareReference(xmlText, images);
  ($('timeRange') as HTMLInputElement).max = String(Math.round(ref.totalTime));
}

let rpcSeq = 0;
const rpcPending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
window.addEventListener('message', (ev) => {
  if (ev.origin !== location.origin) return;
  const d = ev.data;
  if (!d || typeof d !== 'object' || d.ciesReply !== 1) return;
  const p = rpcPending.get(d.reqId);
  if (!p) return;
  rpcPending.delete(d.reqId);
  if (d.ok) p.resolve(d); else p.reject(new Error(String(d.error || 'Website bridge error') + (d.stack ? ' | ' + d.stack : '')));
});

function callSite(msg: Record<string, unknown>, timeoutMs = 240000): Promise<any> {
  const reqId = ++rpcSeq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { if (rpcPending.delete(reqId)) reject(new Error('Website preview RPC timed out')); }, timeoutMs);
    rpcPending.set(reqId, {
      resolve: v => { clearTimeout(timer); resolve(v); },
      reject: e => { clearTimeout(timer); reject(e); },
    });
    try {
      (frame.contentWindow as WindowProxy).postMessage({ ciesMsg: 1, reqId, ...msg }, location.origin);
    } catch (e) {
      clearTimeout(timer); rpcPending.delete(reqId);
      reject(e as Error);
    }
  });
}

async function loadIntoWebsite(zipBuf: ArrayBuffer): Promise<void> {
  const u8 = new Uint8Array(zipBuf.byteLength);
  u8.set(new Uint8Array(zipBuf));
  const r = await callSite({ op: 'loadZip', buf: u8.buffer });
  if (!r.ok) throw new Error('Website failed to load the preset archive');
}

async function captureWebsite(timeMs: number, W: number, H: number) {
  const r = await callSite({ op: 'capture', ms: timeMs, w: W, h: H }, 90000);
  const img = siteImg;
  img.src = r.png;
  await img.decode();
  siteCtx.setTransform(1, 0, 0, 1, 0, 0);
  siteCtx.globalAlpha = 1;
  siteCtx.globalCompositeOperation = 'source-over';
  siteCtx.clearRect(0, 0, W, H);
  siteCtx.drawImage(img, 0, 0, W, H);
}

const dist3 = (d: Uint8ClampedArray, i: number, r: number, g: number, b: number) => Math.abs(d[i] - r) + Math.abs(d[i + 1] - g) + Math.abs(d[i + 2] - b);

function slideExtrema(src: Float32Array, r: number, horizontal: boolean, maxMode: boolean, W: number, H: number): Float32Array {
  const out = new Float32Array(W * H);
  if (horizontal) {
    for (let y = 0; y < H; y++) {
      const row = y * W;
      for (let x = 0; x < W; x++) {
        let best = maxMode ? -1 : 1e9;
        const lo = Math.max(0, x - r), hi = Math.min(W - 1, x + r);
        for (let k = lo; k <= hi; k++) { const v = src[row + k]; if (maxMode ? v > best : v < best) best = v; }
        out[row + x] = best;
      }
    }
  } else {
    for (let y = 0; y < H; y++) {
      const lo = Math.max(0, y - r), hi = Math.min(H - 1, y + r);
      for (let x = 0; x < W; x++) {
        let best = maxMode ? -1 : 1e9;
        for (let yy = lo; yy <= hi; yy++) { const v = src[yy * W + x]; if (maxMode ? v > best : v < best) best = v; }
        out[y * W + x] = best;
      }
    }
  }
  return out;
}

async function renderNow(timeMs: number): Promise<CompareResult> {
  if (!ref) return { rows: [], counts: {}, meanDiff: 0 };
  currentTime = timeMs;
  const W = refCanvas.width, H = refCanvas.height;
  ref.render(refCtx, W, H, timeMs);
  const mapResult = ref.renderLayerMap(mapCtx, W, H, timeMs);

  await captureWebsite(timeMs, W, H);
  const refD = refCtx.getImageData(0, 0, W, H), siteD = siteCtx.getImageData(0, 0, W, H);
  const rb = [refD.data[0], refD.data[1], refD.data[2]], sb = [siteD.data[0], siteD.data[1], siteD.data[2]];
  const minOwned = Math.max(20, Math.round(W * H * 0.00035));
  const n = W * H;

  const siteNonBgArr = new Float32Array(n), refNonBgArr = new Float32Array(n), diffArr = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    siteNonBgArr[p] = dist3(siteD.data, i, sb[0], sb[1], sb[2]) > 35 ? 1 : 0;
    refNonBgArr[p] = dist3(refD.data, i, rb[0], rb[1], rb[2]) > 35 ? 1 : 0;
    diffArr[p] = dist3(refD.data, i, siteD.data[i], siteD.data[i + 1], siteD.data[i + 2]);
  }
  const siteNearArr = slideExtrema(slideExtrema(siteNonBgArr, 6, true, true, W, H), 6, false, true, W, H);
  const minDiffArr = slideExtrema(slideExtrema(diffArr, 3, true, false, W, H), 3, false, false, W, H);

  interface Acc { layer: any; owned: number; refNonBg: number; siteNonBg: number; siteNear: number; match: number; x0: number; y0: number; x1: number; y1: number; }
  const accs = new Map<number, Acc>();
  const mapPx2 = mapCtx.getImageData(0, 0, W, H).data;
  for (const [cid, entry] of mapResult.map.entries()) accs.set(cid, { layer: entry.layer, owned: 0, refNonBg: 0, siteNonBg: 0, siteNear: 0, match: 0, x0: W, y0: H, x1: 0, y1: 0 });

  for (let p = 0; p < n; p++) {
    const mi = p * 4;
    if (mapPx2[mi] < 6) continue;
    const b0 = Math.round((mapPx2[mi] - 16) / 32), b1 = Math.round((mapPx2[mi + 1] - 16) / 32), b2 = Math.round((mapPx2[mi + 2] - 16) / 32);
    if (b0 < 0 || b0 > 7 || b1 < 0 || b1 > 7 || b2 < 0 || b2 > 7) continue;
    const cid = (b0 << 6) | (b1 << 3) | b2;
    const a = accs.get(cid);
    if (!a) continue;
    a.owned++;
    const px = p % W, py = Math.floor(p / W);
    if (px < a.x0) a.x0 = px; if (px > a.x1) a.x1 = px;
    if (py < a.y0) a.y0 = py; if (py > a.y1) a.y1 = py;
    if (refNonBgArr[p]) a.refNonBg++;
    if (siteNonBgArr[p]) a.siteNonBg++;
    if (siteNearArr[p]) a.siteNear++;
    if (minDiffArr[p] < 70) a.match++;
  }

  const rows: LayerRow[] = [];
  let sumDiff = 0;
  if (!diffImgData || diffImgData.width !== W || diffImgData.height !== H) diffImgData = diffCtx.createImageData(W, H);
  const imgDiff = diffImgData;
  for (let i = 0; i < refD.data.length; i += 4) {
    const d = dist3(refD.data, i, siteD.data[i], siteD.data[i + 1], siteD.data[i + 2]);
    sumDiff += d / 3;
    const heat = Math.min(255, Math.round(d * 0.9));
    imgDiff.data[i] = heat;
    imgDiff.data[i + 1] = Math.round(heat * 0.45);
    imgDiff.data[i + 2] = Math.round(heat * 0.25);
    imgDiff.data[i + 3] = 255;
  }
  diffCtx.putImageData(imgDiff, 0, 0);

  for (const a of accs.values()) {
    const l = a.layer;
    let status = 'ok';
    const siteNearRatio = a.siteNear / Math.max(1, a.owned);
    if (a.owned < minOwned || a.refNonBg < a.owned * 0.15) status = 'not-visible';
    else if (a.refNonBg > a.owned * 0.25 && siteNearRatio < 0.2) status = 'missing';
    else if (a.match < a.owned * 0.2) status = 'wrong';
    else if (a.match < a.owned * 0.55) status = 'partial';
    const x0 = a.x0, y0 = a.y0, x1 = a.x1, y1 = a.y1;
    if (status === 'missing' || status === 'wrong') {
      diffCtx.save();
      diffCtx.strokeStyle = status === 'missing' ? '#ff3b5c' : '#ffae2b';
      diffCtx.lineWidth = 2;
      diffCtx.setLineDash([5, 4]);
      diffCtx.strokeRect(x0, y0, Math.max(4, x1 - x0), Math.max(4, y1 - y0));
      diffCtx.fillStyle = status === 'missing' ? '#ff3b5c' : '#ffae2b';
      diffCtx.font = 'bold 11px monospace';
      diffCtx.fillText(String(l.id), x0 + 2, Math.max(12, y0 - 3));
      diffCtx.restore();
    }
    rows.push({
      id: String(l.id), label: l.tag === 'text' ? (l.content || '').slice(0, 18) : (l.label || '').slice(0, 18), tag: l.tag, status,
      ownedPx: a.owned, refNonBg: +(a.refNonBg / Math.max(1, a.owned)).toFixed(2), siteNonBg: +(a.siteNear / Math.max(1, a.owned)).toFixed(2),
      match: +(a.match / Math.max(1, a.owned)).toFixed(2),
      box: `${x0},${y0} to ${x1},${y1}`,
    });
  }
  const order: Record<string, number> = { missing: 0, wrong: 1, partial: 2, ok: 3, 'not-visible': 4 };
  rows.sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9));
  lastRows = rows;
  renderTable();
  const counts: Record<string, number> = {};
  for (const r of rows) counts[r.status] = (counts[r.status] || 0) + 1;
  renderCounts(counts);
  $('timeLabel').textContent = `${(timeMs / 1000).toFixed(3)} s`;
  ($('timeRange') as HTMLInputElement).value = String(Math.round(timeMs));
  ($('timeNum') as HTMLInputElement).value = String(Math.round(timeMs));
  return { rows, counts, meanDiff: +(sumDiff / n).toFixed(1) };
}

const renderCompare = (timeMs: number) => enqueue(() => renderNow(timeMs));

function renderCounts(c: Record<string, number>) {
  const labels: [string, string, string][] = [
    ['missing', 'Missing in website', 'miss'],
    ['wrong', 'Wrong content', 'wrong'],
    ['partial', 'Partial / offset', 'part'],
    ['ok', 'Matching', 'ok'],
    ['not-visible', 'Hidden / offscreen', 'idle'],
  ];
  $('countsRow').innerHTML = labels.map(([k, label, cls]) => `<div class="count ${cls}"><b>${c[k] || 0}</b><span>${label}</span></div>`).join('');
}

function renderTable() {
  const onlyMiss = ($('onlyMissing') as HTMLInputElement).checked;
  const rows = onlyMiss ? lastRows.filter(r => r.status === 'missing' || r.status === 'wrong') : lastRows;
  const statusLabels: Record<string, string> = { missing: 'Missing', wrong: 'Wrong', partial: 'Partial', ok: 'Match', 'not-visible': 'Not visible' };
  $('layerBody').innerHTML = rows.map(r => `<tr class="row-${r.status}"><td>${r.id}</td><td>${escapeHtml(r.tag)}</td><td>${escapeHtml(r.label)}</td><td><span class="chip ${r.status}">${statusLabels[r.status] || escapeHtml(r.status)}</span></td><td>${r.ownedPx}</td><td>${(r.refNonBg * 100).toFixed(0)}% / ${(r.siteNonBg * 100).toFixed(0)}%</td><td>${(r.match * 100).toFixed(0)}%</td><td class="mono">${r.box}</td></tr>`).join('');
}
const escapeHtml = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

async function loadPresetZip(buf: ArrayBuffer, label: string) {
  statusMsg('Unpacking preset and building reference...');
  const entries = await readZip(buf);
  const { xmlText, xmlName } = xmlFromEntries(entries);
  void xmlName;
  await buildReference(xmlText, entries);
  const title = new DOMParser().parseFromString(xmlText, 'application/xml').documentElement.getAttribute('title') || label;
  statusMsg('Loading preset into live website preview. First load compiles WebGL shaders...');
  await loadIntoWebsite(buf);
  statusMsg(`Loaded "${title}" from ${label}. Reference on the left, live website preview in the middle, difference on the right.`);
  await renderCompare(currentTime);
}

async function loadFromLink(url: string) {
  statusMsg('Fetching preset link...');
  const res = await fetch('/api/resolve?url=' + encodeURIComponent(url));
  if (!res.ok) throw new Error((await res.text().catch(() => '')) || `Resolve failed (${res.status})`);
  const buf = await res.arrayBuffer();
  await loadPresetZip(buf, url.slice(0, 60));
}

async function loadXmlText(text: string, name: string) {
  const entries: ZipEntries = new Map([[name, new TextEncoder().encode(text)]]);
  await buildReference(text, entries);
  await callSite({ op: 'loadXml', text, name });
  statusMsg('Loaded XML. Reference on the left, live website preview in the middle.');
  await renderCompare(currentTime);
}

async function runScan(times: number[]) {
  const results = [];
  for (const t of times) {
    const r = await renderCompare(t);
    results.push({
      timeMs: t, counts: r.counts, meanDiff: r.meanDiff,
      missingIds: r.rows.filter(x => x.status === 'missing').map(x => `${x.id}:${x.label}`),
      wrongIds: r.rows.filter(x => x.status === 'wrong').map(x => x.id),
    });
  }
  return results;
}

function showScanSummary(results: Awaited<ReturnType<typeof runScan>>) {
  const sorted = results.slice().sort((a, b) => (b.counts.missing || 0) - (a.counts.missing || 0) || (b.counts.wrong || 0) - (a.counts.wrong || 0) || b.meanDiff - a.meanDiff);
  const top = sorted.slice(0, 40).sort((a, b) => a.timeMs - b.timeMs);
  $('scanBox').hidden = false;
  $('scanBody').innerHTML = top.map(r => `<tr data-scan-ms="${r.timeMs}"><td>${(r.timeMs / 1000).toFixed(3)}s</td><td>${r.counts.missing || 0}</td><td>${r.counts.wrong || 0}</td><td>${r.counts.partial || 0}</td><td>${r.counts.ok || 0}</td><td class="mono">${escapeHtml(r.missingIds.slice(0, 6).join(', '))}</td></tr>`).join('');
  $('scanBody').querySelectorAll('tr').forEach(tr => tr.addEventListener('click', () => { void renderCompare(Number((tr as HTMLElement).dataset.scanMs)); window.scrollTo({ top: 0, behavior: 'smooth' }); }));
}

function wire() {
  $('loadBtn').addEventListener('click', () => { loadFromLink(($('linkInput') as HTMLInputElement).value).catch(e => statusMsg(String(e.message || e), true, e)); });
  $('fileBtn').addEventListener('click', () => ($('fileInput') as HTMLInputElement).click());
  ($('fileInput') as HTMLInputElement).addEventListener('change', async (e) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    try {
      const buf = await f.arrayBuffer();
      if (/\.xml$/i.test(f.name)) await loadXmlText(new TextDecoder().decode(buf), f.name);
      else await loadPresetZip(buf, f.name);
    } catch (err) { statusMsg(String((err as Error).message || err), true, err); }
  });
  $('timeRange').addEventListener('input', () => { if (ref) void renderCompare(Number(($('timeRange') as HTMLInputElement).value)); });
  $('timeNum').addEventListener('change', () => { if (ref) void renderCompare(Number(($('timeNum') as HTMLInputElement).value)); });
  $('onlyMissing').addEventListener('change', renderTable);
  document.querySelectorAll<HTMLButtonElement>('[data-jump]').forEach(b => b.addEventListener('click', () => { if (ref) void renderCompare(Number(b.dataset.jump)); }));
  $('playBtn').addEventListener('click', async () => {
    if (!ref) return;
    playing = !playing;
    $('playBtn').textContent = playing ? 'Pause comparison' : 'Play comparison';
    if (!playing) return;
    let last = performance.now();
    while (playing && ref) {
      const now = performance.now();
      const dt = Math.min(100, now - last); last = now;
      let next = currentTime + dt;
      if (next > ref.totalTime) next = 0;
      await renderCompare(next);
      await new Promise(r => setTimeout(r, 30));
    }
  });
  $('scanBtn').addEventListener('click', async () => {
    if (!ref) return;
    statusMsg('Scanning timeline. Rendering samples on both renderers...');
    const times: number[] = [];
    for (let t = 0; t <= ref.totalTime; t += 500) times.push(t);
    for (let t = 883; t <= 1500; t += 25) if (!times.includes(t)) times.push(t);
    times.sort((a, b) => a - b);
    const summary = await runScan(times);
    showScanSummary(summary);
    statusMsg('Timeline scan complete. Click a row to inspect that frame.');
  });
}

declare global {
  interface Window {
    compareApi?: {
      loadFromLink: (u: string) => Promise<void>;
      loadZip: (b: ArrayBuffer) => Promise<void>;
      renderCompare: (t: number) => Promise<CompareResult>;
      scan: (ts: number[]) => Promise<unknown>;
      captureAt: (t: number) => Promise<{ ref: string; site: string; diff: string; rows: LayerRow[]; counts: Record<string, number> }>;
      ready: () => boolean;
    };
  }
}

window.compareApi = {
  loadFromLink,
  loadZip: (b: ArrayBuffer) => loadPresetZip(b, 'upload.zip'),
  renderCompare,
  scan: (ts: number[]) => runScan(ts),
  captureAt: (t: number) => enqueue(async () => {
    const r = await renderNow(t);
    return { ref: refCanvas.toDataURL('image/png'), site: siteCanvas.toDataURL('image/png'), diff: diffCanvas.toDataURL('image/png'), rows: r.rows, counts: r.counts };
  }),
  ready: () => !!ref,
};

frame.src = '/';
wire();
const params = new URLSearchParams(location.search);
const initialUrl = params.get('url') || 'https://alightcreative.com/am/share/u/cpXu9sjWvdNKLWvmIINMSywbdb93/p/ujTep5T5FH-f165c64a184479fe';
($('linkInput') as HTMLInputElement).value = initialUrl;
loadFromLink(initialUrl).catch(e => statusMsg(String(e?.message || e), true, e));
