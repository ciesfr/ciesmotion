import { test, expect } from 'bun:test';
import { TextPhysicsSim, type GlyphBodySpec, type TextPhysicsParams } from '../src/textphysics';

const boxes: GlyphBodySpec[] = [0, 1, 2, 3].map((i) => ({ index: i, left: i * 40 - 80, right: i * 40 - 50, top: -20, bottom: 20 }));
const baseParams: TextPhysicsParams = {
  startMs: 300, gravity: 9.8, gravityAngleDeg: 90, floorY: 200, solidUntilImpact: true,
  shatterForce: 2.5, bounce: 0.45, spin: 1, friction: 0.5, fadeAfterImpact: true,
  fadeDelaySec: 0.05, fadeDurationSec: 0.2, seed: 1, colliderKind: 'floor', screenW: 800, screenH: 600,
};

test('solid until impact falls and shatters onto the floor deterministically', () => {
  const simA = new TextPhysicsSim(boxes, [1, 0, 0, 1, 400, 100], baseParams, [], []);
  const simB = new TextPhysicsSim(boxes, [1, 0, 0, 1, 400, 100], baseParams, [], []);
  const before = simA.sample(300, [1, 0, 0, 1, 400, 100]);
  expect(before).toBeNull();
  let moved = false, dispersed = false;
  const a0 = simA.sample(450, [1, 0, 0, 1, 400, 100])!;
  const b0 = simB.sample(450, [1, 0, 0, 1, 400, 100])!;
  for (let i = 0; i < 4; i++) {
    expect(a0.get(i)!.dx).toBeCloseTo(b0.get(i)!.dx, 8);
    expect(a0.get(i)!.dy).toBeCloseTo(b0.get(i)!.dy, 8);
    if (Math.abs(a0.get(i)!.dy) > 1) moved = true;
  }
  expect(Math.abs(a0.get(0)!.dy - a0.get(3)!.dy)).toBeLessThan(0.01);
  const a1 = simA.sample(5000, [1, 0, 0, 1, 400, 100])!;
  expect(Math.abs(a1.get(0)!.dx - a1.get(3)!.dx)).toBeGreaterThan(120);
  expect(a1.get(0)!.dy).toBeGreaterThan(20);
  if (moved && Math.abs(a1.get(0)!.dx - a1.get(3)!.dx) > 50) dispersed = true;
  expect(dispersed).toBe(true);
});

test('screen edges contain falling glyphs without NaN', () => {
  const sim = new TextPhysicsSim(boxes, [1, 0, 0, 1, 400, 100], { ...baseParams, colliderKind: 'screen', gravity: 20, gravityAngleDeg: 70, startMs: 0, floorY: 550, solidUntilImpact: false, bounce: 0.8 }, [], []);
  const s = sim.sample(5000, [1, 0, 0, 1, 400, 100])!;
  for (const v of s.values()) {
    expect(Number.isFinite(v.dx)).toBe(true);
    expect(Number.isFinite(v.dy)).toBe(true);
    expect(Number.isFinite(v.rot)).toBe(true);
    expect(v.alpha).toBeGreaterThanOrEqual(0);
    expect(v.alpha).toBeLessThanOrEqual(1);
  }
});
