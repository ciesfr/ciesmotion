export interface EasingSpec {
  type: number;
  count: number;
  reversals: number;
  p: number[];
}

const TYPES: Record<string, number> = {
  cubicBezier: 1, bounce: 2, elastic: 3, cyclic: 4, random: 5, step: 6, elasticStep: 7,
};

const LINEAR: EasingSpec = { type: 0, count: 0, reversals: 0, p: [0, 0, 0, 0, 0, 0, 0, 0] };

export function parseEasing(text: string | null | undefined): EasingSpec {
  if (!text) return LINEAR;
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  let i = 0, reversals = 0;
  for (; i < tokens.length; i++) {
    if (tokens[i] === 'reverse') reversals++;
    else if (tokens[i] === 'local') continue;
    else break;
  }
  const type = TYPES[tokens[i]] ?? 0;
  if (!type) return LINEAR;
  const p = [0, 0, 0, 0, 0, 0, 0, 0];
  let count = 0;
  for (i++; i < tokens.length && count < 8; i++) {
    const v = Number(tokens[i]);
    if (!Number.isFinite(v)) break;
    p[count++] = v;
  }
  return { type, count, reversals, p };
}

interface MathExports {
  am_ease: (type: number, count: number, reversals: number, u: number, ...p: number[]) => number;
  am_simplex2: (x: number, y: number, standard: number) => number;
  am_noise: (x: number, y: number, standard: number) => number;
  am_wave: (cycles: number, kind: number) => number;
  am_unit: (seed: number, k: number) => number;
  am_mix: (x: number) => number;
  memory: WebAssembly.Memory;
  am_displace: (style: number, scatter: number, magnitude: number, seed: number, evolution: number, drift: number, atX: number, atY: number, out: number) => void;
}

let wasm: MathExports | null = null;
let scratch = 0;

export async function initEasing(url = '/easing.wasm'): Promise<void> {
  const imports = { env: { cos: Math.cos, pow: Math.pow, sin: Math.sin, fmod: (a: number, b: number) => a % b } };
  const res = await fetch(url);
  if (!res.ok) throw new Error('easing.wasm failed to load');
  const { instance } = await WebAssembly.instantiate(await res.arrayBuffer(), imports);
  wasm = instance.exports as unknown as MathExports;
  scratch = wasm.memory ? 256 : 0;
}

export function ease(spec: EasingSpec, u: number): number {
  if (spec.type === 0) return u;
  if (wasm) return wasm.am_ease(spec.type, spec.count, spec.reversals, u, ...spec.p);
  return u;
}

export function simplex2(x: number, y: number, standard: boolean): number {
  if (wasm) return wasm.am_simplex2(x, y, standard ? 1 : 0);
  return 0;
}

export function noise(x: number, y: number, standard = false): number {
  if (wasm) return wasm.am_noise(x, y, standard ? 1 : 0);
  if (!standard) return simplex2(x, y, false);
  return Math.max(-1, Math.min(1, simplex2(x, y, false)));
}

export function wave(cycles: number, kind: number): number {
  if (wasm) return wasm.am_wave(cycles, kind);
  const f = cycles - Math.floor(cycles);
  if (kind >= 0.5) return 1 - 4 * Math.abs(((f + 0.25) % 1 + 1) % 1 - 0.5);
  return Math.sin(2 * Math.PI * f);
}

export function unit(seed: number, k: number): number {
  if (wasm) return wasm.am_unit(seed, k);
  return 0;
}

export function mix(x: number): number {
  if (wasm) return wasm.am_mix(x);
  return 0;
}

export function displace(style: number, scatter: number, magnitude: number, seed: number, evolution: number, drift: number, atX: number, atY: number): [number, number] {
  if (wasm) {
    wasm.am_displace(style, scatter, magnitude, seed, evolution, drift, atX, atY, scratch);
    const view = new Float64Array(wasm.memory.buffer, scratch, 2);
    return [view[0], view[1]];
  }
  return [0, 0];
}
