import type { ZipEntries } from './zip';

interface OmBridgeApi {
  load(xmlText: string, files: { name: string; data: Uint8Array; type?: string }[], xmlName: string): Promise<{ layers: number; failedEffects: string[]; failures: string[] }>;
  renderAt(tSec: number, playing: boolean, forceSeek: boolean): boolean;
  setMediaBytes(uri: string, bytes: Uint8Array, type?: string): Promise<number>;
}

interface OmIframeWindow extends Window {
  OMBridge?: OmBridgeApi;
  renderer?: { canvas: HTMLCanvasElement };
}

let iframePromise: Promise<OmIframeWindow> | null = null;
let createSeq = 0;
let loadQueue: Promise<unknown> = Promise.resolve();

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
  iframePromise = new Promise((resolve, reject) => {
    const iframe = document.createElement('iframe');
    iframe.src = '/openmotion/index.html';
    iframe.title = 'Open Motion WebGL engine';
    iframe.setAttribute('aria-hidden', 'true');
    iframe.style.cssText = 'position:fixed;left:-24px;top:0;width:2px;height:2px;opacity:0;pointer-events:none;border:0';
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
    document.body.appendChild(iframe);
  }).catch((err) => { iframePromise = null; throw err; });
  return iframePromise;
}

export class OmEngine {
  static active: OmEngine | null = null;
  private omCanvas: HTMLCanvasElement;
  private ready = true;
  private disposed = false;
  private replacedByOm = false;
  private lastTimeMs = -1;
  private lastPlaying = false;
  private bridge: OmBridgeApi;
  private canvasEl: HTMLCanvasElement;
  private canvasBox: HTMLElement;
  private info: { layers: number; failedEffects: string[]; failures: string[] };

  private constructor(win: OmIframeWindow, bridge: OmBridgeApi, canvasEl: HTMLCanvasElement, canvasBox: HTMLElement, info: { layers: number; failedEffects: string[]; failures: string[] }) {
    this.bridge = bridge;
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
      const bridge = win.OMBridge!;
      const files: { name: string; data: Uint8Array; type: string }[] = [];
      for (const [name, data] of entries) {
        if (/\.xml$/i.test(name) || name === 'manifest.txt') continue;
        files.push({ name, data, type: mimeFor(name) });
      }
      const info = await bridge.load(xmlText, files, xmlName);
      if (mySeq !== createSeq) throw new Error('superseded WebGL load');
      return { win, bridge, info };
    });
    loadQueue = task.catch(() => {});
    const { win, bridge, info } = await task;
    if (info.failedEffects.length) throw new Error(`WebGL renderer missing shaders: ${info.failedEffects.join(', ')}`);
    return new OmEngine(win, bridge, canvasEl, canvasBox, info);
  }

  static cancelPending(): void { createSeq++; }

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
    this.bridge.renderAt(this.lastTimeMs >= 0 ? this.lastTimeMs / 1000 : 0, false, true);
  }

  engineInfo(): { layers: number; failedEffects: string[]; failures: string[] } { return this.info; }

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
    this.bridge.renderAt(timeMs / 1000, playing, forceSeek);
  }

  async setMediaBytes(uri: string, bytes: Uint8Array, type?: string): Promise<number> {
    if (this.disposed) return 0;
    const n = await this.bridge.setMediaBytes(uri, bytes, type);
    this.bridge.renderAt(this.lastTimeMs / 1000, this.lastPlaying, true);
    return n;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.ready = false;
    if (!this.replacedByOm) {
      this.omCanvas.remove();
      this.canvasEl.style.display = '';
    }
    if (OmEngine.active === this) OmEngine.active = null;
  }
}
