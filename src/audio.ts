import { evalAnim, type Layer } from './amxml';

export interface AudioSpec {
  layer: Layer;
  startMs: number;
  endMs: number;
  inMs: number;
  outMs: number; // 0 = open-ended (end of source)
  speed: number;
  loop: boolean;
}

export interface AudioFrame {
  active: boolean;
  sourceMs: number;
  volume: number;
  playbackRate: number;
}

export function audioSpecForLayer(layer: Layer): AudioSpec {
  const startMs = layer.start;
  const endMs = Math.max(startMs, layer.end);
  const inMs = Math.max(0, layer.inTime || 0);
  const rawOut = layer.audioOut ?? 0;
  const outMs = rawOut > inMs ? rawOut : 0;
  const speed = layer.speed > 0 ? layer.speed : 1;
  const loop = layer.retime === 'loop';
  return { layer, startMs, endMs, inMs, outMs, speed, loop };
}

export function computeAudioFrame(spec: AudioSpec, timeMs: number, durationSec: number, playing: boolean): AudioFrame {
  const { startMs, endMs, inMs, outMs, speed, loop } = spec;
  const u = endMs > startMs ? Math.max(0, Math.min(1, (timeMs - startMs) / (endMs - startMs))) : 0;
  const rawGain = evalAnim(spec.layer.gain, 0, u, 1);
  const volume = Number.isFinite(rawGain) ? Math.max(0, Math.min(1, rawGain)) : 1;
  const durMs = Number.isFinite(durationSec) && durationSec > 0 ? durationSec * 1000 : Infinity;
  const endSourceMs = outMs > 0 ? Math.min(outMs, durMs) : durMs;
  let sourceMs = inMs + (timeMs - startMs) * speed;
  const spanMs = endSourceMs - inMs;
  if (loop && spanMs > 1) {
    sourceMs = inMs + (((sourceMs - inMs) % spanMs) + spanMs) % spanMs;
  } else {
    sourceMs = Math.min(sourceMs, endSourceMs);
  }
  sourceMs = Math.max(0, sourceMs);
  const withinSource = loop || spanMs <= 2 || sourceMs < endSourceMs - 2;
  const active = playing && !spec.layer.hidden && timeMs >= startMs && timeMs < endMs && withinSource && spanMs > 2;
  return { active, sourceMs, volume, playbackRate: Math.min(4, Math.max(0.25, speed)) };
}

interface AudioTrack {
  spec: AudioSpec;
  el: HTMLAudioElement;
  url: string;
  ownsUrl: boolean;
  intent: boolean;
  pending: boolean;
  blocked: boolean;
}

export interface AudioSourceInfo {
  bytes?: Uint8Array;
  type?: string;
  externalUrl?: string;
}

export class AudioEngine {
  private tracks: AudioTrack[] = [];
  private container: HTMLDivElement | null = null;
  private lastTimeMs: number | null = null;

  constructor(layers: Layer[], resolveSource: (src: string) => AudioSourceInfo | undefined) {
    const audioLayers = layers.filter((l) => l.tag === 'audio');
    if (!audioLayers.length) return;
    this.container = document.createElement('div');
    this.container.style.display = 'none';
    this.container.setAttribute('data-audio-tracks', '');
    document.body.appendChild(this.container);

    for (const layer of audioLayers) {
      const src = layer.audioSrc || '';
      const info = src ? resolveSource(src) : undefined;
      let url = '';
      let ownsUrl = false;
      if (info?.bytes?.length) {
        url = URL.createObjectURL(new Blob([info.bytes as BlobPart], { type: info.type || 'audio/mpeg' }));
        ownsUrl = true;
      } else if (info?.externalUrl) {
        url = info.externalUrl;
      } else continue;
      const el = document.createElement('audio');
      el.preload = 'auto';
      el.src = url;
      this.container.appendChild(el);
      this.tracks.push({ spec: audioSpecForLayer(layer), el, url, ownsUrl, intent: false, pending: false, blocked: false, });
    }
  }

  get count(): number { return this.tracks.length; }

  private tryPlay(t: AudioTrack): void {
    if (t.pending || t.blocked) return;
    t.pending = true;
    let result: Promise<void> | undefined;
    try { result = t.el.play(); } catch { t.pending = false; t.blocked = true; return; }
    if (result && typeof result.then === 'function') {
      result.then(() => {
        t.pending = false;
        if (!t.intent) t.el.pause();
      }).catch(() => {
        t.pending = false;
        t.blocked = true;
      });
    } else {
      t.pending = false;
    }
  }

  sync(timeMs: number, playing: boolean, forceSeek = false): void {
    // Seek only on explicit seeks, scene-time jumps, or entering a clip. During steady playback
    // let the audio clock run freely; seeking to chase scene time causes stall loops.
    const jumped = this.lastTimeMs !== null && Math.abs(timeMs - this.lastTimeMs) > 300;
    this.lastTimeMs = timeMs;
    for (const t of this.tracks) {
      const frame = computeAudioFrame(t.spec, timeMs, t.el.duration, playing);
      if (Math.abs(t.el.volume - frame.volume) > 0.005) t.el.volume = frame.volume;
      if (Math.abs(t.el.playbackRate - frame.playbackRate) > 0.01) t.el.playbackRate = frame.playbackRate;
      if (frame.active) {
        const targetSec = frame.sourceMs / 1000;
        if (forceSeek || jumped) {
          t.blocked = false;
          if (!t.pending) { try { t.el.currentTime = targetSec; } catch {} }
          t.intent = true;
        } else if (!t.intent) {
          t.intent = true;
          t.blocked = false;
          try { t.el.currentTime = targetSec; } catch {}
        }
        if (t.el.paused) this.tryPlay(t);
      } else {
        t.intent = false;
        t.blocked = false;
        if (!t.el.paused) t.el.pause();
        if (forceSeek && Number.isFinite(t.el.duration) && t.el.duration > 0) {
          const targetSec = Math.min(t.el.duration, frame.sourceMs / 1000);
          try { t.el.currentTime = targetSec; } catch {}
        }
      }
    }
  }

  dispose(): void {
    for (const t of this.tracks) {
      try {
        t.el.pause();
        t.el.removeAttribute('src');
        t.el.load();
      } catch { }
      if (t.ownsUrl) URL.revokeObjectURL(t.url);
    }
    this.container?.remove();
    this.container = null;
    this.tracks = [];
  }
}
