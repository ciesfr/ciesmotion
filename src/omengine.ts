import type { ZipEntries } from './zip';

interface OmInfo {
  layers: number; failedEffects: string[]; failures: string[];
}

interface OmIframeWindow extends Window {
  OMBridge?: unknown;
  renderer?: { canvas: HTMLCanvasElement };
}

let iframePromise: Promise<OmIframeWindow> | null = null;
let createSeq = 0;
let loadQueue: Promise<unknown> = Promise.resolve();

let omRpcSeq = 0;
const omRpcPending = new Map<number, { win: WindowProxy; resolve: (v: any) => void; reject: (e: Error) => void; timer: number }>();
let omListenerReady = false;

function ensureOmRpcListener() {
  if (omListenerReady) return;
  omListenerReady = true;
  window.addEventListener('message', (ev) => {
    if (ev.origin !== location.origin) return;
    const d = ev.data;
    if (!d || typeof d !== 'object' || d.ciesOmReply !== 1) return;
    const p = omRpcPending.get(d.reqId);
    if (!p || ev.source !== p.win) return;
    omRpcPending.delete(d.reqId);
    clearTimeout(p.timer);
    if (d.ok) p.resolve(d.result); else p.reject(new Error(String(d.error || 'Open Motion RPC failed')));
  });
}

function omCall<T = any>(win: WindowProxy, msg: Record<string, unknown>, timeoutMs = 240000): Promise<T> {
  ensureOmRpcListener();
  const reqId = ++omRpcSeq;
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      if (omRpcPending.delete(reqId)) reject(new Error('Open Motion bridge RPC timed out (' + String(msg.op) + ')'));
    }, timeoutMs);
    omRpcPending.set(reqId, { win, resolve, reject, timer });
    try {
      win.postMessage({ ciesOmRpc: 1, reqId, ...msg }, location.origin);
    } catch (e) {
      clearTimeout(timer);
      omRpcPending.delete(reqId);
      reject(e as Error);
    }
  });
}

function mimeFor(name: string): string {
  const ext = name.toLowerCase().split('.').pop();
  switch (ext) {
    case 'png': return 'image/png';
    case 'jpg':
    case 'jpeg': return 'image/jpeg';
    case 'webp': return 'image/webp';
    case 'gif': return 'image/gif';
    case 'svg': return 'image/svg+xml';
    case 'mp4':
    case 'm4v': return 'video/mp4';
    case 'webm': return 'video/webm';
    case 'mp3': return 'audio/mpeg';
    case 'wav': return 'audio/wav';
    case 'm4a': return 'audio/mp4';
    default: return 'application/octet-stream';
  }
}

function loadBridgeWindow(): Promise<OmIframeWindow> {
  if (iframePromise) return iframePromise;
  iframePromise = new Promise<OmIframeWindow>((resolve, reject) => {
    const existing = document.getElementById('omEngineHost') as HTMLIFrameElement | null;
    const iframe = existing || document.createElement('iframe');
    if (existing) {
      iframe.style.cssText = 'position:fixed;left:-24px;top:0;width:2px;height:2px;opacity:0;pointer-events:none;border:0';
    } else {
      iframe.src = '/openmotion/index.html?v=20261228b';
      iframe.title = 'Open Motion WebGL engine';
      iframe.setAttribute('aria-hidden', 'true');
      iframe.style.cssText = 'position:fixed;left:-24px;top:0;width:2px;height:2px;opacity:0;pointer-events:none;border:0';
    }
    const timer = setTimeout(() => reject(new Error('Open Motion engine timed out')), 60000);
    const poll = () => {
      const win = iframe.contentWindow as OmIframeWindow | null;
      if (win?.OMBridge && win?.renderer?.canvas) {
        clearInterval(interval);
        clearTimeout(timer);
        resolve(win);
        return;
      }
    };
    const interval = setInterval(poll, 100);
    iframe.addEventListener('load', poll);
    iframe.addEventListener('error', () => { clearInterval(interval); clearTimeout(timer); reject(new Error('Open Motion engine failed to load')); });
    if (!existing) document.body.appendChild(iframe);
  }).catch((err) => { iframePromise = null; throw err; });
  return iframePromise;
}

export class OmEngine {
  static active: OmEngine | null = null;
  private omWindow: OmIframeWindow;
  private omCanvas: HTMLCanvasElement;
  private ready = true;
  private disposed = false;
  private replacedByOm = false;
  private lastTimeMs = -1;
  private lastPlaying = false;
  private renderBusy = false;
  private pendingRender: { tSec: number; playing: boolean; forceSeek: boolean } | null = null;
  private canvasEl: HTMLCanvasElement;
  private canvasBox: HTMLElement;
  private info: OmInfo;

  private constructor(win: OmIframeWindow, canvasEl: HTMLCanvasElement, canvasBox: HTMLElement, info: OmInfo) {
    this.omWindow = win;
    this.omCanvas = win.renderer!.canvas;
    this.canvasEl = canvasEl;
    this.canvasBox = canvasBox;
    this.info = info;
  }

  static async create(canvasEl: HTMLCanvasElement, canvasBox: HTMLElement, xmlText: string, entries: ZipEntries, xmlName: string): Promise<OmEngine> {
    const mySeq = ++createSeq;
    const task = loadQueue.then(async () => {
      const win = await loadBridgeWindow();
      if (mySeq !== createSeq) throw new Error('superseded WebGL load');
      const files: { name: string; data: Uint8Array; type: string }[] = [];
      for (const [name, data] of entries) {
        if (/\.xml$/i.test(name) || name === 'manifest.txt') continue;
        const copy = new Uint8Array(data.byteLength);
        copy.set(data);
        files.push({ name, data: copy, type: mimeFor(name) });
      }
      const info = await omCall<OmInfo>(win, { op: 'load', xmlText, files, xmlName }, 240000);
      if (mySeq !== createSeq) throw new Error('superseded WebGL load');
      return { win, info };
    });
    loadQueue = task.catch(() => {});
    const { win, info } = await task;
    if (info.failedEffects.length) throw new Error(`WebGL renderer missing shaders: ${info.failedEffects.join(', ')}`);
    return new OmEngine(win, canvasEl, canvasBox, info);
  }

  static cancelPending(): void { createSeq++; }

  private pumpRender(): void {
    if (this.renderBusy || !this.pendingRender || this.disposed) return;
    const args = this.pendingRender;
    this.pendingRender = null;
    this.renderBusy = true;
    omCall(this.omWindow as unknown as WindowProxy, { op: 'renderAt', ...args }, 60000)
      .catch(() => {})
      .finally(() => {
        this.renderBusy = false;
        if (this.pendingRender && !this.disposed) this.pumpRender();
      });
  }

  private sendRender(timeMs: number, playing: boolean, forceSeek: boolean): void {
    this.pendingRender = { tSec: timeMs / 1000, playing, forceSeek };
    this.pumpRender();
  }

  mount(): void {
    if (this.disposed) return;
    const prev = OmEngine.active;
    if (prev && prev !== this) prev.replacedByOm = true;
    OmEngine.active = this;
    this.canvasEl.style.display = 'none';
    const oldCanvas = this.canvasBox.querySelector('canvas:not(#canvas)');
    if (oldCanvas && oldCanvas !== this.omCanvas) oldCanvas.remove();
    this.omCanvas.style.cssText = 'display:block;width:100%;height:100%';
    if (this.omCanvas.parentElement !== this.canvasBox) this.canvasBox.appendChild(this.omCanvas);
    this.lastTimeMs = this.lastTimeMs < 0 ? 0 : this.lastTimeMs;
    this.sendRender(this.lastTimeMs, false, true);
  }

  engineInfo(): OmInfo { return this.info; }

  readyForDraw(): boolean { return this.ready && !this.disposed; }

  resize(cssWidth: number, cssHeight: number, dpr = Math.min(2, window.devicePixelRatio || 1)): void {
    if (this.disposed) return;
    const bw = Math.max(1, Math.round(cssWidth * dpr)), bh = Math.max(1, Math.round(cssHeight * dpr));
    this.canvasEl.width = bw;
    this.canvasEl.height = bh;
    this.omCanvas.style.width = '100%';
    this.omCanvas.style.height = '100%';
  }

  draw(timeMs: number, playing: boolean): void {
    if (this.disposed || !this.ready) return;
    const jumped = Math.abs(timeMs - this.lastTimeMs) > 250 || timeMs < this.lastTimeMs;
    const forceSeek = jumped || !playing || playing !== this.lastPlaying;
    this.lastTimeMs = timeMs;
    this.lastPlaying = playing;
    this.sendRender(timeMs, playing, forceSeek);
  }

  async captureRaw(timeMs: number, outW: number, outH: number): Promise<Uint8Array> {
    if (this.disposed) throw new Error('WebGL renderer disposed');
    this.lastTimeMs = timeMs;
    const r = await omCall<{ pixels: ArrayBuffer; w: number; h: number }>(this.omWindow as unknown as WindowProxy, { op: 'captureRaw', tSec: timeMs / 1000, w: outW, h: outH }, 120000);
    return new Uint8Array(r.pixels);
  }

  async capturePng(timeMs: number, outW: number, outH: number): Promise<string> {
    if (this.disposed) throw new Error('WebGL renderer disposed');
    this.lastTimeMs = timeMs;
    const r = await omCall<{ png: string }>(this.omWindow as unknown as WindowProxy, { op: 'capture', tSec: timeMs / 1000, w: outW, h: outH }, 120000);
    return r.png;
  }

  async setMediaBytes(uri: string, bytes: Uint8Array, type?: string): Promise<number> {
    if (this.disposed) return 0;
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const r = await omCall<{ count: number }>(this.omWindow as unknown as WindowProxy, { op: 'setMediaBytes', uri, bytes: copy, type }, 60000);
    this.sendRender(Math.max(0, this.lastTimeMs), this.lastPlaying, true);
    return r.count;
  }

  async setText(xmlId: string, occurrence: number, text: string): Promise<number> {
    if (this.disposed) return 0;
    const r = await omCall<{ count: number }>(this.omWindow as unknown as WindowProxy, { op: 'setText', xmlId, occurrence, text }, 30000);
    this.sendRender(Math.max(0, this.lastTimeMs), this.lastPlaying, true);
    return r.count;
  }

  async setPreviewQuality(value: string): Promise<boolean> {
    if (this.disposed) return false;
    const r = await omCall<{ ok: boolean }>(this.omWindow as unknown as WindowProxy, { op: 'setPreviewQuality', value }, 30000);
    this.sendRender(Math.max(0, this.lastTimeMs), this.lastPlaying, true);
    return !!r.ok;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.ready = false;
    this.pendingRender = null;
    if (!this.replacedByOm) {
      this.omCanvas.remove();
      this.canvasEl.style.display = '';
    }
    if (OmEngine.active === this) OmEngine.active = null;
  }
}
