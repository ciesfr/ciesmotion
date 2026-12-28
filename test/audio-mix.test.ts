import { describe, test, expect } from 'bun:test';
import { mixPcmTracks, type DecodedPcmTrack } from '../src/mp4export';
import type { Anim, Layer } from '../src/amxml';

const anim = (value: number[]): Anim => ({ value, keys: [], loop: 0, loopPause: 0 });

function makeTrack(overrides: Partial<Layer>, sourceSamples: number, srcRate = 1000, valueFn?: (i: number) => number): DecodedPcmTrack {
  const layer = {
    tag: 'audio', hidden: false, start: 200, end: 600, inTime: 100, audioOut: 0, speed: 1,
    retime: 'off', gain: anim([1]), ...overrides,
  } as unknown as Layer;
  const data = new Float32Array(sourceSamples);
  for (let i = 0; i < sourceSamples; i++) data[i] = valueFn ? valueFn(i) : i * 0.001;
  return { channels: [data, data], sampleRate: srcRate, durationSec: sourceSamples / srcRate, layer };
}

describe('mixPcmTracks', () => {
  test('respects start/end window and inTime source offset', () => {
    const tr = makeTrack({}, 1000);
    const { left } = mixPcmTracks([tr], 1000, 1000);
    expect(left[100]).toBe(0);
    expect(left[199]).toBe(0);
    expect(left[210]).toBeCloseTo(0.11, 3);
    expect(left[350]).toBeCloseTo(0.25, 3);
    expect(left[595]).toBeCloseTo(0.495, 3);
    expect(left[601]).toBe(0);
    expect(left[800]).toBe(0);
  });

  test('applies playback speed and gain', () => {
    const tr = makeTrack({ speed: 2, gain: anim([0.5]) }, 2000);
    const { right } = mixPcmTracks([tr], 1000, 1000);
    // at scene t=350ms: sourceMs = 100 + (350-200)*2 = 400ms -> sample 400 -> 0.4 * 0.5 = 0.2
    expect(right[350]).toBeCloseTo(0.2, 3);
  });

  test('loops source span when retime is loop', () => {
    const tr = makeTrack({ retime: 'loop', audioOut: 100, inTime: 0, start: 200, end: 600 }, 1000);
    const { left } = mixPcmTracks([tr], 1000, 1000);
    // at t=350ms: elapsed 150ms -> loop span 100ms -> sourceMs 50ms -> value 0.05
    expect(left[350]).toBeCloseTo(0.05, 3);
  });

  test('clamps summed output to [-1, 1]', () => {
    const a = makeTrack({ inTime: 0 }, 1000, 1000, () => 0.8);
    const b = makeTrack({ inTime: 0 }, 1000, 1000, () => 0.8);
    const { left } = mixPcmTracks([a, b], 1000, 1000);
    expect(left[300]).toBe(1);
  });
});
