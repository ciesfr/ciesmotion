
export type P2 = [number, number];
export type Affine = [number, number, number, number, number, number];

export interface GlyphBodySpec { index: number; left: number; top: number; right: number; bottom: number }
export interface ColliderShape {
  // Convex local-space polygon; origin is the transform's translation.
  local: P2[];
  poseAt: (ms: number) => Affine;
  startMs?: number;
  endMs?: number;
}

export interface TextPhysicsParams {
  startMs: number;
  gravity: number;
  gravityAngleDeg: number;
  floorY: number;
  solidUntilImpact: boolean;
  shatterForce: number;
  bounce: number;
  spin: number;
  friction: number;
  fadeAfterImpact: boolean;
  fadeDelaySec: number;
  fadeDurationSec: number;
  seed: number;
  colliderKind: 'floor' | 'screen' | 'body';
  screenW: number;
  screenH: number;
}

export interface PhysicsSample { dx: number; dy: number; rot: number; alpha: number }

interface Body {
  slot: number;
  x: number; y: number; angle: number;
  vx: number; vy: number; omega: number;
  w: number; h: number;
  invMass: number; invI: number;
  local: P2[];
  impact: number;
  kicked: boolean;
  hitNormal: P2;
  hitPoint: P2;
}

const PPM = 100;
const DT = 1 / 120;
const MAX_STEPS = 7200;
const MAX_LETTERS = 512;

function mapAffine(m: Affine, x: number, y: number): P2 {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function invertAffine(m: Affine): Affine {
  const det = m[0] * m[3] - m[1] * m[2];
  if (!Number.isFinite(det) || Math.abs(det) < 1e-9) return [1, 0, 0, 1, 0, 0];
  const inv = 1 / det;
  return [m[3] * inv, -m[1] * inv, -m[2] * inv, m[0] * inv, (m[2] * m[5] - m[3] * m[4]) * inv, (m[1] * m[4] - m[0] * m[5]) * inv];
}

function affineRotationDeg(m: Affine): number {
  return Math.atan2(m[1], m[0]) * 180 / Math.PI;
}

function makeBody(g: GlyphBodySpec, startTransform: Affine, inset: number, slot: number): Body {
  const cx = (g.left + g.right) / 2, cy = (g.top + g.bottom) / 2;
  const w = Math.max(1, g.right - g.left), h = Math.max(1, g.bottom - g.top);
  const [wx, wy] = mapAffine(startTransform, cx, cy);
  const sx = Math.hypot(startTransform[0], startTransform[1]) || 1;
  const sy = Math.hypot(startTransform[2], startTransform[3]) || 1;
  const bw = Math.max(2, w * sx * inset), bh = Math.max(2, h * sy * inset);
  const area = Math.max(1, bw * bh);
  const mass = Math.max(0.1, area / (100 * 100));
  const inertia = mass * (bw * bw + bh * bh) / 12;
  const local: P2[] = [[-bw / 2, -bh / 2], [bw / 2, -bh / 2], [bw / 2, bh / 2], [-bw / 2, bh / 2]];
  return {
    slot, x: wx, y: wy, angle: affineRotationDeg(startTransform) * Math.PI / 180,
    vx: 0, vy: 0, omega: 0, w: bw, h: bh,
    invMass: 1 / mass, invI: 1 / Math.max(1, inertia), local, impact: -1, kicked: false,
    hitNormal: [0, -1], hitPoint: [wx, wy],
  };
}

function worldVerts(b: Body): P2[] {
  const c = Math.cos(b.angle), s = Math.sin(b.angle);
  return b.local.map(([x, y]) => [b.x + x * c - y * s, b.y + x * s + y * c]);
}

function polyVerts(local: P2[], m: Affine): P2[] {
  return local.map(([x, y]) => mapAffine(m, x, y));
}

interface Contact { nx: number; ny: number; depth: number; px: number; py: number }

function collideConvex(a: P2[], b: P2[]): Contact | null {
  let minOverlap = Infinity, nx = 0, ny = 0;
  const checkAxes = (poly: P2[]): boolean => {
    for (let i = 0; i < poly.length; i++) {
      const p0 = poly[i], p1 = poly[(i + 1) % poly.length];
      let ax = -(p1[1] - p0[1]), ay = p1[0] - p0[0];
      const len = Math.hypot(ax, ay);
      if (len < 1e-9) continue;
      ax /= len; ay /= len;
      let amin = Infinity, amax = -Infinity, bmin = Infinity, bmax = -Infinity;
      for (const p of a) { const d = p[0] * ax + p[1] * ay; if (d < amin) amin = d; if (d > amax) amax = d; }
      for (const p of b) { const d = p[0] * ax + p[1] * ay; if (d < bmin) bmin = d; if (d > bmax) bmax = d; }
      const overlap = Math.min(amax, bmax) - Math.max(amin, bmin);
      if (overlap <= 0) return false;
      if (overlap < minOverlap) { minOverlap = overlap; nx = ax; ny = ay; }
    }
    return true;
  };
  if (!checkAxes(a) || !checkAxes(b)) return null;
  const ca = a.reduce((s, p) => [s[0] + p[0], s[1] + p[1]], [0, 0]);
  const cb = b.reduce((s, p) => [s[0] + p[0], s[1] + p[1]], [0, 0]);
  const dx = (cb[0] / b.length) - (ca[0] / a.length), dy = (cb[1] / b.length) - (ca[1] / a.length);
  if (dx * nx + dy * ny < 0) { nx = -nx; ny = -ny; }
  const inside = (p: P2, poly: P2[]) => {
    let sign = 0;
    for (let i = 0; i < poly.length; i++) {
      const p0 = poly[i], p1 = poly[(i + 1) % poly.length];
      const cross = (p1[0] - p0[0]) * (p[1] - p0[1]) - (p1[1] - p0[1]) * (p[0] - p0[0]);
      if (Math.abs(cross) < 1e-6) continue;
      const s = cross > 0 ? 1 : -1;
      if (sign === 0) sign = s; else if (s !== sign) return false;
    }
    return true;
  };
  const pts = [...a.filter((p) => inside(p, b)), ...b.filter((p) => inside(p, a))];
  let px = (ca[0] / a.length + cb[0] / b.length) / 2, py = (ca[1] / a.length + cb[1] / b.length) / 2;
  if (pts.length) { px = pts.reduce((s, p) => s + p[0], 0) / pts.length; py = pts.reduce((s, p) => s + p[1], 0) / pts.length; }
  return { nx, ny, depth: minOverlap, px, py };
}

class Rng {
  private state: bigint;
  constructor(seed: number) { this.state = (BigInt(Math.trunc(seed)) ^ 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn; }
  nextUnit(): number {
    this.state = (this.state + 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn;
    let z = this.state;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & 0xffffffffffffffffn;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & 0xffffffffffffffffn;
    z ^= z >> 31n;
    return Number((z >> 11n) & ((1n << 53n) - 1n)) / (2 ** 53);
  }
  nextSigned(): number { return this.nextUnit() * 2 - 1; }
}

interface WorldContact { bodyIdx: number; nx: number; ny: number; px: number; py: number }

export class TextPhysicsSim {
  private params: TextPhysicsParams;
  private startTransform: Affine;
  private startRotRad: number;
  private ppm = PPM;
  private gx = 0; private gy = 0; private gAngle = 0; private gVx = 0; private gVy = 0; private gOmega = 0;
  private worldCenter: P2;
  private bodies: (Body | null)[] = [];
  private impactTimes: number[];
  private worldStarts: P2[] = [];
  private glyphList: GlyphBodySpec[];
  private stepIndex = 0;
  private snapshots: Float64Array[] = [];
  private shattered: boolean;
  private primary: ColliderShape[];
  private extra: ColliderShape[];
  private activeExtraFlags: boolean[] = [];

  constructor(glyphs: GlyphBodySpec[], startTransform: Affine, params: TextPhysicsParams, collider: ColliderShape[], extra: ColliderShape[]) {
    this.params = params;
    this.startTransform = startTransform;
    this.startRotRad = affineRotationDeg(startTransform) * Math.PI / 180;
    this.glyphList = glyphs.slice(0, MAX_LETTERS);
    const count = this.glyphList.length;
    let sumX = 0, sumY = 0;
    for (const g of this.glyphList) {
      const [wx, wy] = mapAffine(startTransform, (g.left + g.right) / 2, (g.top + g.bottom) / 2);
      this.worldStarts.push([wx, wy]);
      sumX += wx; sumY += wy;
    }
    this.worldCenter = count ? [sumX / count, sumY / count] : [0, 0];
    this.gx = this.worldCenter[0]; this.gy = this.worldCenter[1];
    this.impactTimes = new Array(this.glyphList.length).fill(-1);
    this.primary = collider;
    this.extra = extra;
    this.activeExtraFlags = extra.map((e) => this.activeAt(params.startMs, e));
    if (params.solidUntilImpact && count > 0) this.shattered = false;
    else {
      this.shattered = true;
      this.spawnLetters([]);
    }
    this.snapshots.push(this.capture());
  }

  private activeAt(ms: number, s: ColliderShape): boolean {
    return ms >= (s.startMs ?? -Infinity) && ms <= (s.endMs ?? Infinity);
  }

  private startBodyFromState(g: GlyphBodySpec, slot: number, pos: P2, rotRad: number, vel: P2, omega: number, inset: number): Body {
    const b = makeBody(g, this.startTransform, inset, slot);
    b.x = pos[0]; b.y = pos[1]; b.angle = rotRad; b.vx = vel[0]; b.vy = vel[1]; b.omega = omega;
    b.impact = this.impactTimes[b.slot] ?? -1;
    return b;
  }

  private spawnLetters(states: { pos: P2; rot: number; vel: P2 }[], omegas?: number[]) {
    const inset = this.params.solidUntilImpact ? 0.96 : 0.92;
    this.bodies = this.glyphList.map((g, i) => {
      const st = states[i];
      if (st) { const b = this.startBodyFromState(g, i, st.pos, st.rot, st.vel, omegas ? omegas[i] : 0, inset); b.slot = i; b.impact = this.impactTimes[i]; return b; }
      const b = makeBody(g, this.startTransform, inset, i);
      b.impact = this.impactTimes[i] ?? -1;
      return b;
    });
  }

  private shatter(nx: number, ny: number, px: number, py: number) {
    const rest = Math.max(0, Math.min(1, this.params.bounce));
    const states: { pos: P2; rot: number; vel: P2 }[] = [];
    const omegas: number[] = [];
    const rng = new Rng(this.params.seed * 31 + this.glyphList.length * 17);
    const tx = -ny, ty = nx;
    const cs = Math.cos(this.gAngle), sn = Math.sin(this.gAngle);
    for (let i = 0; i < this.glyphList.length; i++) {
      const localX = this.worldStarts[i][0] - this.worldCenter[0];
      const localY = this.worldStarts[i][1] - this.worldCenter[1];
      const wx = this.gx + localX * cs - localY * sn;
      const wy = this.gy + localX * sn + localY * cs;
      const vwx = this.gVx - this.gOmega * localY;
      const vwy = this.gVy + this.gOmega * localX;
      let vx = vwx, vy = vwy;
      const vn = vx * nx + vy * ny;
      if (vn < 0) { const boost = -(1 + rest) * vn; vx += nx * boost; vy += ny * boost; }
      let dx = wx - px, dy = wy - py;
      const dist = Math.hypot(dx, dy);
      if (dist > 1e-4) { dx /= dist; dy /= dist; }
      else {
        const off = i - (this.glyphList.length - 1) * 0.5;
        dx = Math.abs(off) < 0.01 ? rng.nextSigned() : off; dy = -0.5;
        const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
      }
      const jitter = rng.nextSigned() * 0.35;
      let sx = dx * 0.72 + nx * 0.28 + tx * jitter, sy = dy * 0.72 + ny * 0.28 + ty * jitter;
      const sl = Math.hypot(sx, sy) || 1; sx /= sl; sy /= sl;
      const mag = this.params.shatterForce * PPM * (0.65 + rng.nextUnit() * 0.65) / 3.5;
      vx += sx * mag; vy += sy * mag;
      omegas.push(this.gOmega + this.params.spin * rng.nextSigned() * (2.5 + this.params.shatterForce * 0.8));
      states.push({ pos: [wx, wy], rot: this.gAngle + this.startRotRad, vel: [vx, vy] });
    }
    this.shattered = true;
    for (let i = 0; i < this.impactTimes.length; i++) this.impactTimes[i] = this.stepIndex * DT;
    this.spawnLetters(states, omegas);
  }

  private applyImpactKick(b: Body, nx: number, ny: number, px: number, py: number) {
    const rest = Math.max(0, Math.min(1, this.params.bounce));
    const sf = Math.max(0, Math.min(30, this.params.shatterForce)), sp = Math.max(0, Math.min(5, this.params.spin));
    if (sf <= 0 && sp <= 0) return;
    const rng = new Rng(this.params.seed * 131 + b.slot * 977);
    const tx = -ny, ty = nx;
    let dx = b.x - px, dy = b.y - py;
    const dist = Math.hypot(dx, dy);
    if (dist > 1e-4) { dx /= dist; dy /= dist; }
    else { dx = rng.nextSigned(); dy = rng.nextSigned(); const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l; }
    const spread = rng.nextSigned() * 0.35;
    const fan = (b.x - this.worldCenter[0]) / (0.8 * this.ppm);
    const fanX = Math.abs(fan) > 0.02 ? Math.max(-1.2, Math.min(1.2, fan)) : rng.nextSigned() * 0.5;
    let sx = fanX * 0.8 + dx * 0.2 + tx * spread, sy = ny * 0.75 + dy * 0.25 + ty * spread;
    const sl = Math.hypot(sx, sy) || 1; sx /= sl; sy /= sl;
    const mag = sf * PPM * (0.5 + rng.nextUnit() * 0.7) / 3.5;
    let vx = b.vx, vy = b.vy;
    const vn = vx * nx + vy * ny;
    if (vn < 0) { const boost = -(1 + rest) * vn; vx += nx * boost; vy += ny * boost; }
    b.vx = vx + sx * mag; b.vy = vy + sy * mag;
    b.omega += sp * rng.nextSigned() * (2.2 + sf * 0.7) / 4;
  }

  private resolve(body: Body, pushNx: number, pushNy: number, depth: number, px: number, py: number, recordImpact: boolean): boolean {
    const pct = 0.8, slop = 0.5;
    const correction = Math.max(0, depth - slop) * pct;
    body.x += pushNx * correction * body.invMass;
    body.y += pushNy * correction * body.invMass;
    const rx = px - body.x, ry = py - body.y;
    const vpx = body.vx - body.omega * ry, vpy = body.vy + body.omega * rx;
    const vn = vpx * pushNx + vpy * pushNy;
    let contactMag = 0;
    if (vn < 0) {
      const rn = rx * pushNy - ry * pushNx;
      const denom = body.invMass + rn * rn * body.invI;
      const e = vn < -35 ? Math.max(0, Math.min(1, this.params.bounce)) : 0;
      const j = -(1 + e) * vn / Math.max(1e-9, denom);
      body.vx += pushNx * j * body.invMass;
      body.vy += pushNy * j * body.invMass;
      body.omega += (rx * pushNy - ry * pushNx) * j * body.invI;
      const tx = -pushNy, ty = pushNx;
      const vt = vpx * tx + vpy * ty;
      const rt = rx * ty - ry * tx;
      const denomT = body.invMass + rt * rt * body.invI;
      let jt = -vt / Math.max(1e-9, denomT);
      const mu = Math.max(0, this.params.friction);
      jt = Math.max(-j * mu, Math.min(j * mu, jt));
      body.vx += tx * jt * body.invMass;
      body.vy += ty * jt * body.invMass;
      body.omega += (rx * ty - ry * tx) * jt * body.invI;
      contactMag = j;
    }
    if (recordImpact && body.impact < 0) {
      body.impact = (this.stepIndex + 1) * DT;
      body.hitNormal = [pushNx, pushNy];
      body.hitPoint = [px, py];
    }
    return contactMag > 0;
  }

  private advanceOneStep() {
    this.stepIndex++;
    const stepMs = this.params.startMs + this.stepIndex * DT * 1000;
    const p = this.params;
    const gRad = p.gravityAngleDeg * Math.PI / 180;
    const gxAcc = p.gravity * this.ppm * Math.cos(gRad), gyAcc = p.gravity * this.ppm * Math.sin(gRad);

    const staticPolys: P2[][] = [];
    if (p.colliderKind === 'floor') {
      const w = 200000;
      staticPolys.push([[this.worldCenter[0] - w, p.floorY], [this.worldCenter[0] + w, p.floorY], [this.worldCenter[0] + w, p.floorY + 20000], [this.worldCenter[0] - w, p.floorY + 20000]]);
    } else if (p.colliderKind === 'screen') {
      const W = this.params.screenW, H = this.params.screenH, t = 20000;
      staticPolys.push([[-t, -t], [W + t, -t], [W + t, 0], [-t, 0]]);
      staticPolys.push([[-t, H], [W + t, H], [W + t, H + t], [-t, H + t]]);
      staticPolys.push([[-t, -t], [0, -t], [0, H + t], [-t, H + t]]);
      staticPolys.push([[W, -t], [W + t, -t], [W + t, H + t], [W, H + t]]);
    }
    for (const s of this.primary) {
      if (!this.activeAt(stepMs, s)) continue;
      staticPolys.push(polyVerts(s.local, s.poseAt(stepMs)));
    }
    for (let i = 0; i < this.extra.length; i++) {
      const s = this.extra[i];
      if (!this.activeAt(stepMs, s)) continue;
      staticPolys.push(polyVerts(s.local, s.poseAt(stepMs)));
    }

    if (!this.shattered && this.glyphList.length > 0) {
      this.gVx += gxAcc * DT; this.gVy += gyAcc * DT;
      this.gx += this.gVx * DT; this.gy += this.gVy * DT;
      const cs = Math.cos(this.gAngle), sn = Math.sin(this.gAngle);
      let shatterContact: Contact | null = null;
      for (let i = 0; i < this.glyphList.length && !shatterContact; i++) {
        const g = this.glyphList[i];
        const lx = this.worldStarts[i][0] - this.worldCenter[0];
        const ly = this.worldStarts[i][1] - this.worldCenter[1];
        const wx = this.gx + lx * cs - ly * sn;
        const wy = this.gy + lx * sn + ly * cs;
        const w = Math.max(2, (g.right - g.left)) * 0.96, h = Math.max(2, (g.bottom - g.top)) * 0.96;
        const body: Body = { slot: i, x: wx, y: wy, angle: this.gAngle + this.startRotRad, vx: this.gVx, vy: this.gVy, omega: 0, w, h, invMass: 0, invI: 0, local: [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]], impact: -1, kicked: false, hitNormal: [0, -1], hitPoint: [0, 0] };
        const va = worldVerts(body);
        for (const sp of staticPolys) {
          const c = collideConvex(va, sp);
          if (c) { shatterContact = { nx: -c.nx, ny: -c.ny, depth: c.depth, px: c.px, py: c.py }; break; }
        }
      }
      if (shatterContact) this.shatter(shatterContact.nx, shatterContact.ny, shatterContact.px, shatterContact.py);
    } else {
      for (const b of this.bodies) {
        if (!b) continue;
        b.vx += gxAcc * DT; b.vy += gyAcc * DT;
        b.vx *= 0.9995; b.vy *= 0.9995; b.omega *= 0.999;
        b.x += b.vx * DT; b.y += b.vy * DT;
        b.angle += b.omega * DT;
      }
      const kicks: Body[] = [];
      for (let iter = 0; iter < 4; iter++) {
        const verts = this.bodies.map((b) => (b ? worldVerts(b) : null));
        for (let i = 0; i < this.bodies.length; i++) {
          const b = this.bodies[i]; const va = verts[i];
          if (!b || !va) continue;
          for (const sp of staticPolys) {
            const c = collideConvex(va, sp);
            if (!c) continue;
            const nx = -c.nx, ny = -c.ny;
            this.resolve(b, nx, ny, c.depth, c.px, c.py, iter === 0);
          }
        }
        for (let i = 0; i < this.bodies.length; i++) {
          const bi = this.bodies[i];
          if (!bi) continue;
          for (let j = i + 1; j < this.bodies.length; j++) {
            const bj = this.bodies[j];
            if (!bj) continue;
            const dx = bj.x - bi.x, dy = bj.y - bi.y;
            const rMax = (Math.hypot(bi.w, bi.h) + Math.hypot(bj.w, bj.h)) * 0.5;
            if (Math.abs(dx) > rMax || Math.abs(dy) > rMax) continue;
            const c = collideConvex(verts[i]!, verts[j]!);
            if (!c) continue;
            this.resolvePair(bi, bj, c);
          }
        }
      }
      for (const b of this.bodies) {
        if (b && b.impact >= 0 && !b.kicked) {
          b.kicked = true;
          this.applyImpactKick(b, b.hitNormal[0], b.hitNormal[1], b.hitPoint[0], b.hitPoint[1]);
        }
      }
    }
    if (this.snapshots.length < MAX_STEPS) this.snapshots.push(this.capture());
  }


  private resolvePair(a: Body, b: Body, c: Contact) {
    const totalInv = a.invMass + b.invMass;
    if (totalInv <= 0) return;
    const corr = Math.max(0, c.depth - 0.5) * 0.6 / totalInv;
    a.x -= c.nx * corr * a.invMass; a.y -= c.ny * corr * a.invMass;
    b.x += c.nx * corr * b.invMass; b.y += c.ny * corr * b.invMass;
    const rax = c.px - a.x, ray = c.py - a.y, rbx = c.px - b.x, rby = c.py - b.y;
    const vax = a.vx - a.omega * ray, vay = a.vy + a.omega * rax;
    const vbx = b.vx - b.omega * rby, vby = b.vy + b.omega * rbx;
    const rvx = vbx - vax, rvy = vby - vay;
    const vn = rvx * c.nx + rvy * c.ny;
    if (vn >= 0) return;
    const rn = (rax * c.ny - ray * c.nx) ** 2 * a.invI + (rbx * c.ny - rby * c.nx) ** 2 * b.invI;
    const e = vn < -35 ? Math.max(0, Math.min(1, this.params.bounce)) : 0;
    const j = -(1 + e) * vn / Math.max(1e-9, totalInv + rn);
    a.vx -= c.nx * j * a.invMass; a.vy -= c.ny * j * a.invMass; a.omega -= (rax * c.ny - ray * c.nx) * j * a.invI;
    b.vx += c.nx * j * b.invMass; b.vy += c.ny * j * b.invMass; b.omega += (rbx * c.ny - rby * c.nx) * j * b.invI;
  }

  private capture(): Float64Array {
    const out = new Float64Array(this.glyphList.length * 4);
    const cs = Math.cos(this.gAngle), sn = Math.sin(this.gAngle);
    for (let i = 0; i < this.glyphList.length; i++) {
      const o = i * 4;
      if (!this.shattered) {
        const localX = this.worldStarts[i][0] - this.worldCenter[0];
        const localY = this.worldStarts[i][1] - this.worldCenter[1];
        out[o] = this.gx + localX * cs - localY * sn;
        out[o + 1] = this.gy + localX * sn + localY * cs;
        out[o + 2] = this.gAngle * 180 / Math.PI + affineRotationDeg(this.startTransform);
      } else {
        const b = this.bodies[i];
        if (b) { out[o] = b.x; out[o + 1] = b.y; out[o + 2] = b.angle * 180 / Math.PI; }
        else { out[o] = this.worldStarts[i][0]; out[o + 1] = this.worldStarts[i][1]; out[o + 2] = affineRotationDeg(this.startTransform); }
      }
      out[o + 3] = this.impactTimes[i];
    }
    return out;
  }

  sample(timeMs: number, nowTransform: Affine): Map<number, PhysicsSample> | null {
    if (!this.glyphList.length || timeMs <= this.params.startMs) return null;
    const elapsed = Math.max(0, (timeMs - this.params.startMs) / 1000);
    const exact = elapsed / DT;
    const s0 = Math.max(0, Math.min(MAX_STEPS - 1, Math.floor(exact)));
    const s1 = Math.min(MAX_STEPS - 1, s0 + 1);
    const frac = Math.max(0, Math.min(1, exact - s0));
    this.ensure(s0);
    this.ensure(s1);
    const a = this.snapshots[s0] || this.snapshots[this.snapshots.length - 1];
    const b = this.snapshots[s1] || this.snapshots[this.snapshots.length - 1];
    const inv = invertAffine(nowTransform);
    const nowRot = affineRotationDeg(nowTransform);
    const out = new Map<number, PhysicsSample>();
    for (let i = 0; i < this.glyphList.length; i++) {
      const g = this.glyphList[i];
      const cx = (g.left + g.right) / 2, cy = (g.top + g.bottom) / 2;
      const wx = a[i * 4] + (b[i * 4] - a[i * 4]) * frac;
      const wy = a[i * 4 + 1] + (b[i * 4 + 1] - a[i * 4 + 1]) * frac;
      const wa = a[i * 4 + 2] + (b[i * 4 + 2] - a[i * 4 + 2]) * frac;
      const imp = a[i * 4 + 3];
      const lx = inv[0] * wx + inv[2] * wy + inv[4];
      const ly = inv[1] * wx + inv[3] * wy + inv[5];
      let alpha = 1;
      if (this.params.fadeAfterImpact && imp >= 0) {
        const since = elapsed - imp;
        if (since > this.params.fadeDelaySec) alpha = Math.max(0, Math.min(1, 1 - (since - this.params.fadeDelaySec) / Math.max(1e-4, this.params.fadeDurationSec)));
      }
      out.set(g.index, { dx: lx - cx, dy: ly - cy, rot: wa - nowRot, alpha });
    }
    return out;
  }

  private ensure(target: number) {
    const capped = Math.max(0, Math.min(MAX_STEPS - 1, target));
    while (this.stepIndex < capped) this.advanceOneStep();
  }
}

