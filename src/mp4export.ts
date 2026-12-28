/*! mp4-muxer - MIT License, Copyright (c) 2023 Vanilagy. Full license text in THIRD_PARTY_NOTICES.txt. */
import { Muxer, ArrayBufferTarget } from 'mp4-muxer';
import { audioSpecForLayer, computeAudioFrame, type AudioSpec } from './audio';
import type { Layer } from './amxml';

export interface DecodedPcmTrack {
  channels: Float32Array[];
  sampleRate: number;
  durationSec: number;
  layer: Layer;
}

export interface MixedPcm {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
}

export class ExportCancelledError extends Error {
  constructor() { super('Export cancelled'); this.name = 'ExportCancelledError'; }
}

export function mixPcmTracks(tracks: DecodedPcmTrack[], durationMs: number, sampleRate = 48000): MixedPcm {
  const total = Math.max(0, Math.ceil((durationMs / 1000) * sampleRate));
  const left = new Float32Array(total), right = new Float32Array(total);

  const sampleAt = (ch: Float32Array, pos: number): number => {
    if (pos <= 0) return ch[0] || 0;
    const i = Math.floor(pos);
    if (i >= ch.length - 1) return ch[ch.length - 1] || 0;
    const f = pos - i;
    return ch[i] * (1 - f) + ch[i + 1] * f;
  };

  for (const t of tracks) {
    const spec: AudioSpec = audioSpecForLayer(t.layer);
    if (t.layer.hidden) continue;
    const c0 = t.channels[0], c1 = t.channels[1] || c0;
    if (!c0 || !c0.length) continue;
    const srcRate = t.sampleRate > 0 ? t.sampleRate : sampleRate;
    const first = Math.max(0, Math.ceil((spec.startMs / 1000) * sampleRate));
    const last = Math.min(total, Math.ceil((spec.endMs / 1000) * sampleRate));

    for (let i = first; i < last; i++) {
      const timeMs = (i / sampleRate) * 1000;
      const f = computeAudioFrame(spec, timeMs, t.durationSec, true);
      if (!f.active) continue;
      const edgeFade = Math.max(0, Math.min(1, (timeMs - spec.startMs) / 2, (spec.endMs - timeMs) / 2));
      const vol = f.volume * edgeFade;
      const pos = (f.sourceMs / 1000) * srcRate;
      left[i] += sampleAt(c0, pos) * vol;
      right[i] += sampleAt(c1, pos) * vol;
    }
  }

  for (let i = 0; i < total; i++) {
    left[i] = Math.max(-1, Math.min(1, left[i]));
    right[i] = Math.max(-1, Math.min(1, right[i]));
  }
  return { left, right, sampleRate };
}

export async function decodeAudioTracksForExport(
  layers: Layer[],
  resolveSource: (src: string) => { bytes?: Uint8Array; type?: string; externalUrl?: string } | undefined,
): Promise<DecodedPcmTrack[]> {
  const audioLayers = layers.filter(l => l.tag === 'audio' && l.audioSrc && !l.hidden);
  if (!audioLayers.length) return [];
  const ctx = new AudioContext();
  try {
    const out: DecodedPcmTrack[] = [];
    for (const layer of audioLayers) {
      const info = resolveSource(layer.audioSrc!);
      if (!info) continue;
      try {
        let buf: ArrayBuffer;
        if (info.bytes?.length) {
          buf = info.bytes.slice().buffer as ArrayBuffer;
        } else if (info.externalUrl) {
          const res = await fetch(info.externalUrl);
          if (!res.ok) throw new Error(`Audio fetch ${res.status}`);
          buf = await res.arrayBuffer();
        } else continue;
        const decoded = await ctx.decodeAudioData(buf);
        const ch0 = decoded.getChannelData(0);
        const ch1 = decoded.numberOfChannels > 1 ? decoded.getChannelData(1) : ch0;
        out.push({ channels: [ch0, ch1], sampleRate: decoded.sampleRate, durationSec: decoded.duration, layer });
      } catch (e) {
        console.warn('MP4 export: skipping undecodable audio track', layer.id, e);
      }
    }
    return out;
  } finally {
    try { await ctx.close(); } catch {}
  }
}

const H264_CANDIDATES = ['avc1.640028', 'avc1.640033', 'avc1.4D401F', 'avc1.42E01E'];

async function pickH264Codec(width: number, height: number, fps: number, bitrate: number): Promise<string> {
  for (const codec of H264_CANDIDATES) {
    try {
      const res = await VideoEncoder.isConfigSupported({ codec, width, height, bitrate, framerate: fps, avc: { format: 'avc' }, latencyMode: 'realtime' });
      if (res.supported) return codec;
    } catch {}
  }
  throw new Error('This browser cannot encode H.264 MP4 video. Open in Chrome, Edge, or Safari.');
}

async function pickAudioCodec(): Promise<'aac' | 'opus' | null> {
  if (typeof AudioEncoder === 'undefined') return null;
  try {
    const aac = await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 160000 });
    if (aac.supported) return 'aac';
  } catch {}
  try {
    const opus = await AudioEncoder.isConfigSupported({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2, bitrate: 128000 });
    if (opus.supported) return 'opus';
  } catch {}
  return null;
}

export interface Mp4ExportParams {
  width: number;
  height: number;
  fps: number;
  durationMs: number;
  includeAudio: boolean;
  renderFrame: (timeMs: number, width: number, height: number) => Promise<Uint8Array>;
  prepareAudio: () => Promise<MixedPcm | null>;
  onProgress: (fraction: number, label: string) => void;
  cancelSignal: { cancelled: boolean };
}

export async function exportMp4(params: Mp4ExportParams): Promise<{ blob: Blob; audioCodec: string; frames: number }> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
    throw new Error('WebCodecs is unavailable in this browser. Open in Chrome, Edge, or Safari.');
  }
  const W = Math.max(2, Math.round(params.width / 2) * 2);
  const H = Math.max(2, Math.round(params.height / 2) * 2);
  const fps = Math.max(1, Math.min(120, Math.round(params.fps)));
  const durationMs = Math.max(100, Math.round(params.durationMs));
  const totalFrames = Math.max(1, Math.ceil((durationMs / 1000) * fps));
  const bitrate = Math.round(Math.min(16_000_000, Math.max(4_000_000, W * H * fps * 0.2)));
  const videoCodec = await pickH264Codec(W, H, fps, bitrate);
  const audioCodec = params.includeAudio ? await pickAudioCodec() : null;

  let pcm: MixedPcm | null = null;
  if (audioCodec && params.includeAudio) {
    params.onProgress(0.02, 'Mixing audio track...');
    pcm = await params.prepareAudio();
    if (params.cancelSignal.cancelled) throw new ExportCancelledError();
    if (!pcm || (!pcm.left.some(v => v !== 0) && !pcm.right.some(v => v !== 0))) {
      pcm = null;
    }
  }

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: 'avc', width: W, height: H, frameRate: fps },
    audio: pcm && audioCodec ? { codec: audioCodec, numberOfChannels: 2, sampleRate: pcm.sampleRate } : undefined,
    fastStart: 'in-memory',
    firstTimestampBehavior: 'offset',
  });

  let encError: Error | null = null;
  let decodeIndex = 0;
  const frameDurUs = Math.round(1e6 / fps);
  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => {
      const dts = decodeIndex * frameDurUs;
      decodeIndex++;
      const cto = chunk.timestamp - dts;
      muxer.addVideoChunk(chunk, meta, undefined, cto);
    },
    error: e => { encError = e instanceof Error ? e : new Error(String(e)); },
  });
  videoEncoder.configure({ codec: videoCodec, width: W, height: H, bitrate, framerate: fps, avc: { format: 'avc' }, latencyMode: 'realtime' });

  let audioEncoder: AudioEncoder | null = null;
  if (pcm && audioCodec) {
    audioEncoder = new AudioEncoder({
      output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
      error: e => { encError = e instanceof Error ? e : new Error(String(e)); },
    });
    audioEncoder.configure({
      codec: audioCodec === 'aac' ? 'mp4a.40.2' : 'opus',
      sampleRate: pcm.sampleRate,
      numberOfChannels: 2,
      bitrate: audioCodec === 'aac' ? 160000 : 128000,
    });
  }

  try {
    if (pcm && audioEncoder) {
      const SR = pcm.sampleRate;
      const frameSize = audioCodec === 'aac' ? 1024 : 960;
      const totalSamples = Math.min(pcm.left.length, pcm.right.length);
      params.onProgress(0.08, 'Encoding audio...');
      for (let off = 0; off < totalSamples; off += frameSize) {
        if (params.cancelSignal.cancelled) throw new ExportCancelledError();
        const n = Math.min(frameSize, totalSamples - off);
        const data = new Float32Array(frameSize * 2);
        data.set(pcm.left.subarray(off, off + n), 0);
        data.set(pcm.right.subarray(off, off + n), frameSize);
        const ad = new AudioData({
          format: 'f32-planar',
          sampleRate: SR,
          numberOfFrames: frameSize,
          numberOfChannels: 2,
          timestamp: Math.round((off / SR) * 1e6),
          data,
        });
        audioEncoder.encode(ad);
        ad.close();
        if (audioEncoder.encodeQueueSize > 64) await new Promise(r => setTimeout(r, 5));
      }
      await audioEncoder.flush();
      audioEncoder.close();
      audioEncoder = null;
      if (encError) throw encError;
    }

    for (let i = 0; i < totalFrames; i++) {
      if (params.cancelSignal.cancelled) throw new ExportCancelledError();
      const ms = (i * 1000) / fps;
      const rgba = await params.renderFrame(ms, W, H);
      const ts = Math.round((i * 1e6) / fps);
      const duration = Math.max(1, Math.round(((i + 1) * 1e6) / fps) - ts);
      const vf = new VideoFrame(new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength), {
        format: 'RGBA',
        codedWidth: W,
        codedHeight: H,
        timestamp: ts,
        duration,
      });
      try {
        videoEncoder.encode(vf, { keyFrame: i % fps === 0 });
      } finally {
        vf.close();
      }
      while (videoEncoder.encodeQueueSize > 6 && !params.cancelSignal.cancelled) {
        await new Promise(r => setTimeout(r, 8));
      }
      if (i % 2 === 0) {
        const frac = 0.12 + 0.84 * ((i + 1) / totalFrames);
        params.onProgress(frac, `Rendering video: frame ${i + 1} / ${totalFrames} (${Math.round(((i + 1) / totalFrames) * 100)}%)`);
        await new Promise(r => setTimeout(r, 0));
      }
    }

    await videoEncoder.flush();
    if (videoEncoder.state !== 'closed') videoEncoder.close();
    if (audioEncoder && audioEncoder.state !== 'closed') { audioEncoder.close(); audioEncoder = null; }
    if (encError) throw encError;

    params.onProgress(0.98, 'Finalizing MP4 file...');
    muxer.finalize();
    return { blob: new Blob([target.buffer], { type: 'video/mp4' }), audioCodec: pcm ? String(audioCodec) : 'none', frames: totalFrames };
  } catch (e) {
    if (videoEncoder.state !== 'closed') { try { videoEncoder.close(); } catch {} }
    if (audioEncoder && audioEncoder.state !== 'closed') { try { audioEncoder.close(); } catch {} }
    throw e;
  }
}
