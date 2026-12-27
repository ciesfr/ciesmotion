import { evalAnim, type Anim, type Effect, type Layer } from './amxml';
import { mix, noise, unit, wave, displace } from './easing';
import { effectParamScalar, usesGenericSkSL, targetNameFor } from './effectdefs';

export interface MotionDelta {
  x: number;
  y: number;
  z: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  stretchX: number;
  stretchY: number;
  skewX: number;
  opacity: number;
  echoCount: number;
  echoSeconds: number;
  echoAlpha: number;
}

const ZERO: MotionDelta = { x: 0, y: 0, z: 0, rotation: 0, scaleX: 1, scaleY: 1, stretchX: 1, stretchY: 1, skewX: 0, opacity: 1, echoCount: 0, echoSeconds: 0, echoAlpha: 0 };

const TWO_PI = 2 * Math.PI;

export function param(e: Effect, name: string, t: number, fallback: number, i = 0): number {
  return effectParamScalar(e, name, i, t, fallback);
}

function paramAt(e: Effect, name: string, i: number, t: number, fallback: number): number {
  return effectParamScalar(e, name, i, t, fallback);
}

function integral(e: Effect, name: string, layer: Layer, seconds: number, fallback: number): number {
  const length = (layer.end - layer.start) / 1000;
  if (!(length > 0)) return param(e, name, 0, fallback) * seconds;
  if (seconds === 0) return 0;
  const marks: number[] = [0, seconds];
  for (const a of Object.values(e.props)) {
    if (!a.keys.length) continue;
    for (const k of a.keys) {
      const sec = k.t * length;
      if (sec > Math.min(0, seconds) && sec < Math.max(0, seconds)) marks.push(sec);
    }
  }
  marks.sort((x, y) => x - y);
  const f = (sec: number) => param(e, name, sec / length, fallback);
  let sum = 0;
  for (let i = 0; i + 1 < marks.length; i++) {
    const a0 = marks[i], b = marks[i + 1], span = b - a0;
    if (!(span > 1e-7)) continue;
    const panels = Math.max(1, Math.min(16, Math.ceil(span / 0.05)));
    const h = span / panels;
    for (let p = 0; p < panels; p++) {
      const x0 = a0 + p * h;
      sum += (h / 6) * (f(x0) + 4 * f(x0 + h / 2) + f(x0 + h));
    }
  }
  return sum;
}

function sum120(e: Effect, name: string, layer: Layer, seconds: number, fallback: number): number {
  const length = (layer.end - layer.start) / 1000;
  if (!(length > 0)) return param(e, name, 0, fallback) * seconds;
  const steps = Math.max(1, Math.min(2400, Math.ceil(Math.abs(seconds) * 120)));
  const h = seconds / steps;
  let sum = 0;
  for (let i = 0; i < steps; i++) sum += param(e, name, (i + 0.5) * h / length, fallback) * h;
  return sum;
}

function toward(deg: number, dist: number): [number, number] {
  const a = deg * TWO_PI / 360;
  return [Math.cos(a) * dist, Math.sin(a) * dist];
}

function plane(seed: number, channel: number): number { return seed * 7.919 + channel * 101.37 + 0.5; }

function seedOf(layer: Layer, e: Effect, t: number, channel: number): number {
  const seed = Math.round(param(e, 'seed', t, 1) * 1000);
  const base = mix(mix(layer.noiseId || layer.idNum) ^ mix(seed + 0x51ed27) ^ (channel * 0x632be59bd9b4e019));
  return base;
}

export function applyMotion(layer: Layer, timeMs: number, out: MotionDelta = { ...ZERO }): MotionDelta {
  out.x = out.y = out.z = out.rotation = 0;
  out.scaleX = out.scaleY = out.stretchX = out.stretchY = out.opacity = 1;
  out.skewX = 0;
  out.echoCount = 0;
  if (layer.hidden) return out;
  const span = layer.end - layer.start;
  const t = span > 0 ? Math.max(0, Math.min(1, (timeMs - layer.start) / span)) : 0;
  const seconds = Math.max(0, (timeMs - layer.start) / 1000);
  const shortId = (e: Effect) => {
    const cut = e.id.lastIndexOf('.');
    return cut >= 0 ? e.id.slice(cut + 1) : e.id;
  };
  for (const e of layer.effects) {
    if (e.hidden) continue;
    if (usesGenericSkSL(e)) continue;
    const tid = targetNameFor(e.id);
    const shortRaw = e.id.startsWith('com.alightcreative.') ? e.id.slice(e.id.lastIndexOf('.') + 1) : e.id;
    const id = tid || shortRaw;
    if (id === 'autoshake' || shortRaw === 'shake2' || shortRaw === 'shake') {
      const freq = integral(e, 'frequency', layer, seconds, 2) + param(e, 'evolution', t, 0);
      const seed = param(e, 'seed', t, 0), mag = param(e, 'magnitude', t, 50), angle = param(e, 'angle', t, 45);
      const slack = param(e, 'slack', t, 0.25);
      const standard = param(e, 'pattern', t, 0) > 0.5, alightStyle = param(e, 'style', t, 0) > 0.5;
      const along = alightStyle ? noise(freq, seed) : standard ? noise(freq, seed, true) : noise(freq, plane(seed, 0));
      const across = alightStyle ? noise(freq - 12.6135, seed - 56.9425) : standard ? noise(freq + 7.225, seed - 8.075, true) : noise(freq, plane(seed, 1));
      const depth = standard ? noise(freq + 3.61, seed + 5.27, true) : noise(freq, plane(seed, 2));
      const a = toward(angle, mag * along);
      const b = toward(angle + 90, mag * slack * across);
      out.x += a[0] + b[0]; out.y += a[1] + b[1];
      out.z += param(e, 'zshake', t, 0) * depth;
    } else if (id === 'randomdisplace') {
      const drift = integral(e, 'speed', layer, seconds, 1);
      const d = displace(param(e, 'style', t, 0) >= 0.5 ? 1 : 0, param(e, 'scatter', t, 0.5), param(e, 'magnitude', t, 50), param(e, 'seed', t, 0), param(e, 'evolution', t, 0), drift, out.x, out.y);
      out.x += d[0]; out.y += d[1];
    } else if (id === 'randomjitter' || shortRaw === 'jitter') {
      const k = Math.floor(integral(e, 'frequency', layer, seconds, 30));
      const seed = mix(Math.round(param(e, 'seed', t, 0) * 1000) + 0x51ed27);
      const mag = param(e, 'magnitude', t, 25), angle = param(e, 'angle', t, 45);
      const along = (k & 1 ? -1 : 1) * (0.35 + 0.65 * unit(seed, k));
      const a = toward(angle, mag * along);
      const b = toward(angle + 90, mag * param(e, 'slack', t, 0) * (2 * unit(seed ^ 1, k) - 1));
      out.x += a[0] + b[0]; out.y += a[1] + b[1];
      out.z += param(e, 'zjitter', t, 0) * (2 * unit(seed ^ 2, k) - 1);
    } else if (id === 'oscillate' || shortRaw === 'oscillate2' || shortRaw === 'oscillate3') {
      const c = integral(e, 'frequency', layer, seconds, 2) + param(e, 'phase', t, 0) / 2;
      const kind = param(e, 'wave', t, 0), mag = param(e, 'magnitude', t, 25), angle = param(e, 'angle', t, 45);
      const direction = Math.round(param(e, 'direction', t, 0));
      if (direction === 1) out.z += mag * wave(c, kind);
      else if (direction === 2) {
        const a = toward(angle, mag * wave(c + 0.25, kind));
        const b = toward(angle + 90, mag * wave(c, kind));
        out.x += a[0] + b[0]; out.y += a[1] + b[1];
      } else {
        const a = toward(angle, mag * wave(c, kind));
        out.x += a[0]; out.y += a[1];
      }
    } else if (id === 'swing' || shortRaw === 'swing2') {
      const cycles = param(e, 'style', t, 0) > 0.5 ? param(e, 'freq', t, 2) * seconds : sum120(e, 'freq', layer, seconds, 2);
      const w = wave((cycles + param(e, 'phase', t, 0)) / 2, param(e, 'wave', t, 0));
      const a1 = param(e, 'angle1', t, -30), a2 = param(e, 'angle2', t, 30);
      out.rotation += (a1 + a2) / 2 + (a2 - a1) / 2 * w;
    } else if (id === 'spin') {
      out.rotation += (6 * (param(e, 'style', t, 0) > 0.5 ? sum120(e, 'rpm', layer, seconds, 60) : integral(e, 'rpm', layer, seconds, 60))) % 360;
    } else if (id === 'pulsesize' || shortRaw === 'pulsate2' || shortRaw === 'pulsate') {
      const style = param(e, 'style', t, 0);
      const c = style > 1.5 ? sum120(e, 'frequency', layer, seconds, 2) : style > 0.5 ? param(e, 'frequency', t, 2) * seconds : integral(e, 'frequency', layer, seconds, 2);
      const w = wave(c + param(e, 'phase', t, 0) / 2, param(e, 'wave', t, 0));
      const shrink = param(e, 'shrink', t, 0.9), grow = param(e, 'grow', t, 1.1);
      const k = Math.max(0, (shrink + grow) / 2 + (grow - shrink) / 2 * w);
      out.scaleX *= k; out.scaleY *= k;
    } else if (id === 'pulseopacity' || shortRaw === 'pulseopacity2') {
      const c = integral(e, 'frequency', layer, seconds, 2) + param(e, 'phase', t, 0) / 2;
      const w = wave(c, param(e, 'wave', t, 0));
      const strength = Math.max(0, param(e, 'strength', t, 1));
      out.opacity *= Math.max(0, Math.min(1, 1 - strength * (0.5 - 0.5 * w)));
    } else if (id === 'scaleassist') {
      const s = param(e, 'scale', t, 1), damp = param(e, 'damp', t, 1);
      const axis = Math.round(param(e, 'axis', t, 3));
      if (axis !== 1) out.scaleX *= s;
      if (axis === 1) out.scaleY *= s;
      else if (axis === 2) out.scaleY *= s * damp;
      else if (axis === 3) out.scaleY *= 1 - damp * (s - 1);
    } else if (id === 'echo') {
      const count = param(e, 'count', t, 1);
      const standard = param(e, 'style', t, 0) >= 0.5;
      const n = Math.max(0, Math.min(20, standard ? Math.round(count) : Math.floor(count + 1e-4)));
      const sec = Math.max(-60, Math.min(60, param(e, 'seconds', t, 0.5)));
      const alpha = Math.max(0, Math.min(1, param(e, 'alpha', t, 1)));
      if (n > 0 && sec !== 0) { out.echoCount = n; out.echoSeconds = sec; out.echoAlpha = alpha; }
    }
  }
  return out;
}

export function isMotionEffect(effectId: string): boolean {
  const cut = effectId.lastIndexOf('.');
  const id = cut >= 0 ? effectId.slice(cut + 1) : effectId;
  return MOTION_IDS.has(id);
}

const MOTION_IDS = new Set([
  'shake2', 'autoshake', 'randomdisplace', 'randomjitter', 'jitter', 'oscillate', 'oscillate3', 'swing', 'swing2',
  'spin', 'pulsate2', 'pulsesize', 'pulseopacity2', 'pulseopacity', 'stretch2', 'stretch', 'scaleassist', 'echo',
]);

export { paramAt };
