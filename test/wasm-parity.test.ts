import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'fs';
import { parseEasing } from '../src/easing';

function waveRef(cycles: number, kind: number): number {
  const f = cycles - Math.floor(cycles);
  if (kind >= 0.5) return 1 - 4 * Math.abs(((f + 0.25) % 1) - 0.5);
  return Math.sin(2 * Math.PI * f);
}

describe('wasm motion core parity', () => {
  test('wave matches JS reference', async () => {
    const bytes = readFileSync(new URL('../public/easing.wasm', import.meta.url));
    const { instance } = await WebAssembly.instantiate(bytes, { env: { cos: Math.cos, pow: Math.pow, sin: Math.sin, fmod: (a: number, b: number) => a % b } });
    const w = instance.exports.am_wave as (c: number, k: number) => number;
    for (const [c, k] of [[0.1234, 0], [2.75, 0], [0.6, 1], [3.3, 1], [-0.4, 1]]) {
      expect(w(c, k)).toBeCloseTo(waveRef(c, k), 6);
    }
  });
  test('easing parse still works', () => {
    expect(parseEasing('cubicBezier 0.42 0 0.58 1').type).toBe(1);
  });
});
