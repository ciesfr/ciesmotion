import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'fs';
import { readZip, writeZip, crc32 } from '../src/zip';
import { parseEasing } from '../src/easing';

describe('zip', () => {
  test('round-trips stored entries with unicode names', async () => {
    const entries = new Map<string, Uint8Array>([
      ['project.xml', new TextEncoder().encode('<scene title="t"/>')],
      ['media/café photo.png', new Uint8Array([1, 2, 3, 4, 5])],
    ]);
    const zip = writeZip(entries);
    const back = await readZip(zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength) as ArrayBuffer);
    expect([...back.keys()].sort()).toEqual([...entries.keys()].sort());
    expect(new TextDecoder().decode(back.get('project.xml')!)).toBe('<scene title="t"/>');
    expect([...back.get('media/café photo.png')!]).toEqual([1, 2, 3, 4, 5]);
  });

  test('crc32 matches known value', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });
});

describe('easing parser', () => {
  test('parses type, params and reverse', () => {
    expect(parseEasing('local cubicBezier 0.42 0.0 0.58 1.0')).toEqual({
      type: 1, count: 4, reversals: 0, p: [0.42, 0, 0.58, 1, 0, 0, 0, 0],
    });
    expect(parseEasing('reverse bounce 0.5 0.5')).toMatchObject({ type: 2, count: 2, reversals: 1 });
    expect(parseEasing('').type).toBe(0);
  });
});

describe('easing wasm core', () => {
  test('matches AbsentMotion easing for linear and cubicBezier', async () => {
    const bytes = readFileSync(new URL('../public/easing.wasm', import.meta.url));
    const { instance } = await WebAssembly.instantiate(bytes, { env: { cos: Math.cos, pow: Math.pow, sin: Math.sin, fmod: (a: number, b: number) => a % b } });
    const ease = instance.exports.am_ease as (...a: number[]) => number;
    expect(ease(0, 0, 0, 0.25, 0, 0, 0, 0, 0, 0, 0, 0)).toBeCloseTo(0.25, 5);
    expect(ease(1, 4, 0, 0.5, 0.42, 0, 0.58, 1, 0, 0, 0, 0)).toBeCloseTo(0.5, 4);
    expect(ease(1, 4, 1, 0.25, 0.42, 0, 0.58, 1, 0, 0, 0, 0)).toBeCloseTo(1 - ease(1, 4, 0, 0.75, 0.42, 0, 0.58, 1, 0, 0, 0, 0), 4);
    expect(ease(2, 2, 0, 1, 0.5, 0.5, 0, 0, 0, 0, 0, 0)).toBeCloseTo(1, 4);
  });
});
