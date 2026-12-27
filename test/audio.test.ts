import { describe, expect, test } from 'bun:test';
import { audioSpecForLayer, computeAudioFrame } from '../src/audio';
import type { Layer } from '../src/amxml';

function mkLayer(over: Partial<Layer>): Layer {
  return {
    id: 'a', idNum: 1, noiseId: 0, tag: 'audio', label: 'a', parent: null, pathLayer: null,
    clippingMask: false, ignoreCamera: false, borders: [], shadow: null, gradient: null,
    retime: 'off', retimeIn: 0, retimeOut: 0, retimeLength: -1,
    frameAnim: { value: [], keys: [], loop: 0, loopPause: 0 },
    speedMap: { value: [], keys: [], loop: 0, loopPause: 0 },
    camera: null, lightType: '', modelSrc: '', modelPose: '', modelMaterials: [],
    start: 1000, end: 5000, hidden: false, blending: '', fillType: '', fillImage: '', fillVideo: '',
    mediaFillMode: 'fill', shape: '', text: null,
    transform: {
      location: { value: [], keys: [], loop: 0, loopPause: 0 }, scale: { value: [], keys: [], loop: 0, loopPause: 0 },
      rotation: { value: [], keys: [], loop: 0, loopPause: 0 }, opacity: { value: [], keys: [], loop: 0, loopPause: 0 },
      pivot: { value: [], keys: [], loop: 0, loopPause: 0 }, skew: { value: [], keys: [], loop: 0, loopPause: 0 },
      anchor: { value: [], keys: [], loop: 0, loopPause: 0 }, tilt: { value: [], keys: [], loop: 0, loopPause: 0 },
    },
    props: {}, fillColor: { value: [], keys: [], loop: 0, loopPause: 0 }, outline: null, stroke: null,
    drawingStrokes: [], paintStrokes: [], mediaCrop: null, effects: [], speed: 1, inTime: 0,
    ...over,
  };
}

describe('audio timing and volume math', () => {
  test('maps scene time into trimmed source time and stops at trim out', () => {
    const spec = audioSpecForLayer(mkLayer({ start: 1000, end: 5000, inTime: 200, audioOut: 2200, audioSrc: 'a.wav' }));
    const f0 = computeAudioFrame(spec, 1000, 10, true);
    expect(f0.active).toBe(true);
    expect(f0.sourceMs).toBe(200);
    const fMid = computeAudioFrame(spec, 2500, 10, true);
    expect(fMid.active).toBe(true);
    expect(fMid.sourceMs).toBe(1700);
    expect(computeAudioFrame(spec, 3100, 10, true).active).toBe(false);
  });

  test('respects play/pause, layer window, hidden flag, and speed', () => {
    const spec = audioSpecForLayer(mkLayer({ start: 1000, end: 4000, speed: 2, inTime: 100 }));
    expect(computeAudioFrame(spec, 1500, 10, false).active).toBe(false);
    expect(computeAudioFrame(spec, 500, 10, true).active).toBe(false);
    expect(computeAudioFrame(spec, 4000, 10, true).active).toBe(false);
    const f = computeAudioFrame(spec, 1500, 10, true);
    expect(f.active).toBe(true);
    expect(f.sourceMs).toBe(1100);
    expect(f.playbackRate).toBe(2);
    const hSpec = audioSpecForLayer(mkLayer({ start: 0, end: 4000, hidden: true }));
    expect(computeAudioFrame(hSpec, 1000, 10, true).active).toBe(false);
  });

  test('evaluates gain envelopes and clamps volume to [0,1]', () => {
    const spec = audioSpecForLayer(mkLayer({ start: 0, end: 2000, gain: { value: [0.8], keys: [], loop: 0, loopPause: 0 } }));
    expect(computeAudioFrame(spec, 1000, 5, true).volume).toBeCloseTo(0.8, 5);
    const loud = audioSpecForLayer(mkLayer({ start: 0, end: 2000, gain: { value: [3], keys: [], loop: 0, loopPause: 0 } }));
    expect(computeAudioFrame(loud, 1000, 5, true).volume).toBe(1);
    const neg = audioSpecForLayer(mkLayer({ start: 0, end: 2000, gain: { value: [-0.5], keys: [], loop: 0, loopPause: 0 } }));
    expect(computeAudioFrame(neg, 1000, 5, true).volume).toBe(0);
  });

  test('loops source span when retime is loop', () => {
    const spec = audioSpecForLayer(mkLayer({ start: 0, end: 9000, inTime: 100, audioOut: 2100, retime: 'loop' }));
    const f = computeAudioFrame(spec, 2500, 10, true);
    expect(f.active).toBe(true);
    expect(f.sourceMs).toBe(600);
  });
});
