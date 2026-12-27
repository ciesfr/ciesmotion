
export interface ModelMaterial {
  color: [number, number, number, number];
  textureColor?: [number, number, number, number];
  textureImage?: ImageBitmap;
  doubleSided: boolean;
  name?: string;
}

export interface ModelMesh {
  positions: Float32Array; // normalized, y-down/z-forward converted
  normals: Float32Array;
  uvs: Float32Array;
  colors: Uint32Array; // ARGB per vertex
  triangles: Uint32Array;
  triMat: Uint32Array;
  triPart: Int32Array;
  materials: ModelMaterial[];
  twoSided: boolean;
}

export type OpenEntry = (relativeName: string) => Uint8Array | undefined;

function packARGB(r: number, g: number, b: number, a = 1): number {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
  return ((c(a) << 24) | (c(r) << 16) | (c(g) << 8) | c(b)) >>> 0;
}

async function decodeImage(bytes: Uint8Array): Promise<ImageBitmap | undefined> {
  try { return await createImageBitmap(new Blob([bytes as BlobPart])); } catch { return undefined; }
}
function imageAverage(bmp: ImageBitmap): [number, number, number, number] | undefined {
  try {
    const cv = document.createElement('canvas'); cv.width = 1; cv.height = 1;
    const cx = cv.getContext('2d');
    if (!cx) return undefined;
    cx.drawImage(bmp, 0, 0, 1, 1);
    const d = cx.getImageData(0, 0, 1, 1).data;
    return [d[0] / 255, d[1] / 255, d[2] / 255, d[3] / 255];
  } catch { return undefined; }
}

function base64Bytes(s: string): Uint8Array {
  const i = s.indexOf(',');
  const b = atob((i >= 0 ? s.slice(i + 1) : s).replace(/\s+/g, ''));
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
}

interface RawMesh {
  positions: number[]; normals: number[]; uvs: number[]; colors: number[];
  triangles: number[]; triMat: number[];
  materials: ModelMaterial[];
  twoSided: boolean;
}

function finalize(raw: RawMesh): ModelMesh {
  const triCount = Math.floor(raw.triangles.length / 3);
  const stride = triCount > 50000 ? Math.ceil(triCount / 50000) : 1;
  const oldTris = raw.triangles;
  const newPos: number[] = [], newNor: number[] = [], newUV: number[] = [], newCol: number[] = [];
  const newTris: number[] = [], triMat: number[] = [];
  for (let t = 0; t < triCount; t += stride) {
    const c = oldTris[t * 3] * 3, d = oldTris[t * 3 + 1] * 3, e = oldTris[t * 3 + 2] * 3;
    const base = newPos.length / 3;
    for (const v of [oldTris[t * 3], oldTris[t * 3 + 1], oldTris[t * 3 + 2]]) {
      const o = v * 3;
      newPos.push(raw.positions[o], raw.positions[o + 1], raw.positions[o + 2]);
      newNor.push(raw.normals[o] || 0, raw.normals[o + 1] || 0, raw.normals[o + 2] || 0);
      newUV.push(raw.uvs[v * 2] || 0, raw.uvs[v * 2 + 1] || 0);
      newCol.push(raw.colors[v] >>> 0);
    }
    newTris.push(base, base + 1, base + 2);
    triMat.push(raw.triMat[t] ?? 0);
  }
  for (let t = 0; t < newTris.length; t += 3) {
    const ia = newTris[t] * 3, ib = newTris[t + 1] * 3, ic = newTris[t + 2] * 3;
    const ux = newPos[ib] - newPos[ia], uy = newPos[ib + 1] - newPos[ia + 1], uz = newPos[ib + 2] - newPos[ia + 2];
    const vx = newPos[ic] - newPos[ia], vy = newPos[ic + 1] - newPos[ia + 1], vz = newPos[ic + 2] - newPos[ia + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    for (const vi of [ia, ib, ic]) {
      if (Math.hypot(newNor[vi], newNor[vi + 1], newNor[vi + 2]) < 0.01) { newNor[vi] = nx; newNor[vi + 1] = ny; newNor[vi + 2] = nz; }
    }
  }
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < newPos.length; i += 3) {
    minX = Math.min(minX, newPos[i]); maxX = Math.max(maxX, newPos[i]);
    minY = Math.min(minY, newPos[i + 1]); maxY = Math.max(maxY, newPos[i + 1]);
    minZ = Math.min(minZ, newPos[i + 2]); maxZ = Math.max(maxZ, newPos[i + 2]);
  }
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2, cz = (minZ + maxZ) / 2;
  let radius = 0;
  for (let i = 0; i < newPos.length; i += 3) radius = Math.max(radius, Math.hypot(newPos[i] - cx, newPos[i + 1] - cy, newPos[i + 2] - cz));
  radius = radius || 1;
  const normPos = new Float32Array(newPos.length);
  for (let i = 0; i < newPos.length; i += 3) {
    normPos[i] = (newPos[i] - cx) / radius; normPos[i + 1] = (newPos[i + 1] - cy) / radius; normPos[i + 2] = (newPos[i + 2] - cz) / radius;
  }
  return {
    positions: normPos, normals: new Float32Array(newNor), uvs: new Float32Array(newUV), colors: new Uint32Array(newCol),
    triangles: new Uint32Array(newTris), triMat: new Uint32Array(triMat), triPart: new Int32Array(triMat.length).fill(-1),
    materials: raw.materials.length ? raw.materials : [{ color: [0.8, 0.8, 0.85, 1], doubleSided: true }],
    twoSided: raw.twoSided,
  };
}

function parseMtl(text: string): Map<string, { color: [number, number, number, number]; mapKd?: string }> {
  const out = new Map<string, { color: [number, number, number, number]; mapKd?: string }>();
  let cur: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    const cmd = (parts[0] || '').toLowerCase();
    if (cmd === 'newmtl') { cur = parts.slice(1).join(' '); if (cur && !out.has(cur)) out.set(cur, { color: [0.8, 0.8, 0.8, 1] }); }
    else if (cur) {
      const m = out.get(cur)!;
      if (cmd === 'kd') m.color = [Number(parts[1]) || 0, Number(parts[2]) || 0, Number(parts[3]) || 0, m.color[3]];
      else if (cmd === 'd') m.color[3] = parts[1] !== undefined ? Number(parts[1]) : 1;
      else if (cmd === 'tr') m.color[3] = parts[1] !== undefined ? 1 - Number(parts[1]) : 1;
      else if (cmd === 'map_kd') m.mapKd = line.slice(line.indexOf(parts[1])).trim().split(/\s+/).pop();
    }
  }
  return out;
}

async function parseObj(text: string, open: OpenEntry, dir: string): Promise<ModelMesh> {
  const positions: number[][] = [], uvs: number[][] = [], norms: number[][] = [];
  const outP: number[] = [], outN: number[] = [], outUV: number[] = [], outC: number[] = [], tris: number[] = [], triMat: number[] = [];
  const materials: ModelMaterial[] = [{ color: [0.82, 0.82, 0.86, 1], doubleSided: true }];
  let matIndex = 0;
  const cache = new Map<string, number>();
  const mtlPaths: string[] = [];
  const lines = text.split(/\r?\n/);
  for (const line of lines) { const s = line.trim(); if (s.startsWith('mtllib')) mtlPaths.push(s.slice(6).trim()); }
  const mtlMap = new Map<string, { color: [number, number, number, number]; mapKd?: string }>();
  for (const p of mtlPaths) {
    const bytes = open(dir + p) || open(p);
    if (bytes) for (const [k, v] of parseMtl(new TextDecoder().decode(bytes))) mtlMap.set(k, v);
  }
  const materialFor = (name: string | null): number => {
    if (!name) return 0;
    const found = mtlMap.get(name);
    if (!found) return 0;
    let idx = materials.findIndex((m) => m.name === name);
    if (idx < 0) { idx = materials.length; materials.push({ color: found.color, doubleSided: false, name }); }
    return idx;
  };
  for (const line of lines) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    const parts = s.split(/\s+/);
    const cmd = parts[0];
    if (cmd === 'v') positions.push([Number(parts[1]) || 0, Number(parts[2]) || 0, Number(parts[3]) || 0]);
    else if (cmd === 'vt') uvs.push([Number(parts[1]) || 0, Number(parts[2]) || 0]);
    else if (cmd === 'vn') norms.push([Number(parts[1]) || 0, Number(parts[2]) || 0, Number(parts[3]) || 0]);
    else if (cmd === 'usemtl') matIndex = materialFor(parts.slice(1).join(' '));
    else if (cmd === 'f') {
      const corners = parts.slice(1);
      const idxs = corners.map((tok) => {
        const key = `${tok}:${matIndex}`;
        const hit = cache.get(key);
        if (hit !== undefined) return hit;
        const seg = tok.split('/');
        const pi = Number(seg[0]); const vi = pi > 0 ? pi - 1 : positions.length + pi;
        const ti = seg[1] ? Number(seg[1]) : 0; const uIdx = ti > 0 ? ti - 1 : uvs.length + ti;
        const ni = seg[2] ? Number(seg[2]) : 0; const nIdx = ni > 0 ? ni - 1 : norms.length + ni;
        const uv = uvs[uIdx] || [0, 0];
        const v = positions[vi] || [0, 0, 0], n = norms[nIdx];
        const id = outP.length / 3;
        outP.push(v[0], -v[1], -v[2]);
        if (n) outN.push(n[0], -n[1], -n[2]); else outN.push(0, 0, 0);
        outUV.push(uv[0], uv[1]);
        outC.push(packARGB(...materials[matIndex].color));
        cache.set(key, id);
        return id;
      });
      for (let i = 1; i + 1 < idxs.length; i++) { tris.push(idxs[0], idxs[i], idxs[i + 1]); triMat.push(matIndex); }
    }
  }
  for (const m of materials) {
    const found = [...mtlMap.entries()].find(([k]) => k === m.name)?.[1];
    if (found?.mapKd) {
      const b = open(dir + found.mapKd) || open(found.mapKd) || open((found.mapKd || '').split('/').pop() || '');
      if (b) { const bmp = await decodeImage(b); if (bmp) { m.textureImage = bmp; m.textureColor = imageAverage(bmp); } }
    }
  }
  return finalize({ positions: outP, normals: outN, uvs: outUV, colors: outC, triangles: tris, triMat, materials, twoSided: false });
}

type M4 = number[];
const I4 = (): M4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function m4mul(a: M4, b: M4): M4 {
  const o = new Array(16).fill(0);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) { let s = 0; for (let k = 0; k < 4; k++) s += a[r * 4 + k] * b[k * 4 + c]; o[r * 4 + c] = s; }
  return o;
}
function nodeMatrix(n: any): M4 {
  if (Array.isArray(n.matrix) && n.matrix.length === 16) {
    // glTF matrices are column-major.
    const m = n.matrix, r: number[] = [];
    for (let row = 0; row < 4; row++) for (let col = 0; col < 4; col++) r.push(m[col * 4 + row]);
    return r;
  }
  const t = n.translation || [0, 0, 0], s = n.scale || [1, 1, 1], q = n.rotation || [0, 0, 0, 1];
  const [x, y, z, w] = q.map(Number);
  const xx = x * x, yy = y * y, zz = z * z, xy = x * y, xz = x * z, yz = y * z, wx = w * x, wy = w * y, wz = w * z;
  const R = [
    1 - 2 * (yy + zz), 2 * (xy - wz), 2 * (xz + wy), 0,
    2 * (xy + wz), 1 - 2 * (xx + zz), 2 * (yz - wx), 0,
    2 * (xz - wy), 2 * (yz + wx), 1 - 2 * (xx + yy), 0,
    0, 0, 0, 1,
  ];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) R[r * 4 + c] *= s[c];
  R[3] = t[0]; R[7] = t[1]; R[11] = t[2];
  return R;
}

function applyM4Point(m: M4, x: number, y: number, z: number): [number, number, number] {
  const w = m[12] * x + m[13] * y + m[14] * z + m[15] || 1;
  return [(m[0] * x + m[1] * y + m[2] * z + m[3]) / w, (m[4] * x + m[5] * y + m[6] * z + m[7]) / w, (m[8] * x + m[9] * y + m[10] * z + m[11]) / w];
}

async function parseGltf(bytes: Uint8Array, open: OpenEntry, dir: string): Promise<ModelMesh> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let jsonText = '', binChunk: Uint8Array | null = null;
  if (bytes.length >= 12 && view.getUint32(0, true) === 0x46546c67) {
    let at = 12;
    while (at + 8 <= bytes.length) {
      const len = view.getUint32(at, true), type = view.getUint32(at + 4, true), start = at + 8;
      if (start + len > bytes.length) break;
      if (type === 0x4e4f534a && !jsonText) jsonText = new TextDecoder().decode(bytes.subarray(start, start + len));
      else if (type === 0x004e4942 && !binChunk) binChunk = bytes.subarray(start, start + len);
      at = start + ((len + 3) & ~3);
    }
  } else jsonText = new TextDecoder().decode(bytes);
  const json = JSON.parse(jsonText);
  const buffers: Uint8Array[] = await Promise.all((json.buffers || []).map(async (b: any) => {
    if (!b.uri) return binChunk || new Uint8Array(0);
    if (String(b.uri).startsWith('data:')) return base64Bytes(String(b.uri));
    const clean = decodeURIComponent(String(b.uri));
    const ext = open(dir + clean) || open(clean) || open(clean.split('/').pop() || clean);
    if (!ext) throw new Error('Missing glTF buffer ' + clean);
    return ext;
  }));
  const views = json.bufferViews || [], accessors = json.accessors || [];
  const readAccessor = (index: number, normalizeInts = true): { data: Float32Array; comps: number } | null => {
    const a = accessors[index];
    if (!a || a.bufferView === undefined) return null;
    const v = views[a.bufferView], buf = buffers[v.buffer || 0];
    if (!buf) return null;
    const comps = a.type === 'SCALAR' ? 1 : a.type === 'VEC2' ? 2 : a.type === 'VEC3' ? 3 : a.type === 'VEC4' ? 4 : a.type === 'MAT4' ? 16 : 0;
    if (!comps) return null;
    const ct = a.componentType;
    const size = ct === 5120 || ct === 5121 ? 1 : ct === 5122 || ct === 5123 ? 2 : 4;
    const stride = v.byteStride || comps * size;
    const base = (v.byteOffset || 0) + (a.byteOffset || 0);
    const count = a.count || 0;
    const out = new Float32Array(count * comps);
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const norm = normalizeInts && (a.normalized || ct === 5121 || ct === 5123);
    for (let i = 0; i < count; i++) for (let c = 0; c < comps; c++) {
      const o = base + i * stride + c * size;
      if (o + size > buf.byteLength) return null;
      let val = 0;
      if (ct === 5126) val = dv.getFloat32(o, true);
      else if (ct === 5121) val = dv.getUint8(o);
      else if (ct === 5123) val = dv.getUint16(o, true);
      else if (ct === 5125) val = dv.getUint32(o, true);
      else if (ct === 5120) val = dv.getInt8(o);
      else if (ct === 5122) val = dv.getInt16(o, true);
      if (norm) {
        if (ct === 5121) val /= 255;
        else if (ct === 5123) val /= 65535;
        else if (ct === 5120) val = Math.max(-1, val / 127);
        else if (ct === 5122) val = Math.max(-1, val / 32767);
      }
      out[i * comps + c] = val;
    }
    return { data: out, comps };
  };
  const materials: ModelMaterial[] = (json.materials || []).map((m: any) => {
    const pbr = m.pbrMetallicRoughness || {};
    const bc = pbr.baseColorFactor || [1, 1, 1, 1];
    const col = bc as number[];
    return { color: [col[0] ?? 1, col[1] ?? 1, col[2] ?? 1, col[3] ?? 1], doubleSided: m.doubleSided === true, name: m.name };
  });
  if (!materials.length) materials.push({ color: [0.82, 0.82, 0.86, 1], doubleSided: false });
  const texList = json.textures || [], images = json.images || [];
  const texColors = new Map<number, [number, number, number, number]>();
  const texImages = new Map<number, ImageBitmap>();
  await Promise.all(texList.map(async (t: any, ti: number) => {
    const img = images[t.source];
    if (!img) return;
    let bytes: Uint8Array | null = null;
    if (img.uri) {
      const u = String(img.uri);
      bytes = u.startsWith('data:') ? base64Bytes(u) : (open(dir + decodeURIComponent(u)) || open(decodeURIComponent(u)) || null);
    } else if (img.bufferView !== undefined) {
      const v = views[img.bufferView], b = buffers[v.buffer || 0];
      if (b) bytes = b.subarray(v.byteOffset || 0, (v.byteOffset || 0) + (v.byteLength || 0));
    }
    if (bytes) { const bmp = await decodeImage(bytes); if (bmp) { texImages.set(ti, bmp); const c = imageAverage(bmp); if (c) texColors.set(ti, c); } }
  }));
  (json.materials || []).forEach((m: any, i: number) => {
    const ti = m.pbrMetallicRoughness?.baseColorTexture?.index;
    if (ti !== undefined && texColors.has(ti)) materials[i].textureColor = texColors.get(ti);
    if (ti !== undefined && texImages.has(ti)) materials[i].textureImage = texImages.get(ti);
  });

  const outP: number[] = [], outN: number[] = [], outUV: number[] = [], outC: number[] = [], tris: number[] = [], triMat: number[] = [];
  let allTwo = true;
  const emitPrimitive = (prim: any, mat4: M4) => {
    const attr = prim.attributes || {};
    const posA = readAccessor(attr.POSITION, true);
    if (!posA || !posA.comps) return;
    const normA = attr.NORMAL !== undefined ? readAccessor(attr.NORMAL, true) : null;
    const colorA = attr.COLOR_0 !== undefined ? readAccessor(attr.COLOR_0, true) : null;
    const uvA = attr.TEXCOORD_0 !== undefined ? readAccessor(attr.TEXCOORD_0, true) : null;
    const mi = prim.material !== undefined && prim.material >= 0 && prim.material < materials.length ? prim.material : 0;
    if (!materials[mi].doubleSided) allTwo = false;
    const count = posA.data.length / 3;
    const startV = outP.length / 3;
    const mc = materials[mi].textureColor || materials[mi].color;
    for (let i = 0; i < count; i++) {
      let x = posA.data[i * 3], y = posA.data[i * 3 + 1], z = posA.data[i * 3 + 2];
      [x, y, z] = applyM4Point(mat4, x, y, z);
      outP.push(x, -y, -z);
      if (normA) {
        const [nx, ny, nz] = applyM4Point(mat4, normA.data[i * 3], normA.data[i * 3 + 1], normA.data[i * 3 + 2]);
        outN.push(nx, -ny, -nz);
      } else outN.push(0, 0, 0);
      if (uvA) outUV.push(uvA.data[i * uvA.comps] || 0, uvA.data[i * uvA.comps + 1] || 0); else outUV.push(0, 0);
      if (colorA) outC.push(packARGB(colorA.data[i * (colorA.comps || 4)], colorA.data[i * (colorA.comps || 4) + 1], colorA.data[i * (colorA.comps || 4) + 2], colorA.data[i * (colorA.comps || 4) + 3] ?? 1));
      else outC.push(packARGB(mc[0], mc[1], mc[2], mc[3]));
    }
    let indices: number[];
    if (prim.indices !== undefined) {
      const ia = readAccessor(prim.indices, false);
      indices = ia ? Array.from(ia.data, (n) => Math.trunc(n)) : [];
    } else indices = Array.from({ length: count }, (_v, i) => i);
    const mode = prim.mode === undefined ? 4 : prim.mode;
    if (mode === 4) {
      for (let k = 0; k + 2 < indices.length; k += 3) { tris.push(startV + indices[k], startV + indices[k + 1], startV + indices[k + 2]); triMat.push(mi); }
    } else if (mode === 5) {
      for (let k = 0; k + 2 < indices.length; k++) {
        const a = indices[k], b = indices[k + 1], c = indices[k + 2];
        if (k % 2 === 0) { tris.push(startV + a, startV + b, startV + c); } else { tris.push(startV + a, startV + c, startV + b); }
        triMat.push(mi);
      }
    } else if (mode === 6) {
      for (let k = 1; k + 1 < indices.length; k++) { tris.push(startV + indices[0], startV + indices[k], startV + indices[k + 1]); triMat.push(mi); }
    }
  };

  const nodes = json.nodes || [];
  if (nodes.length) {
    const childrenSet = new Set<number>();
    nodes.forEach((n: any) => (n.children || []).forEach((c: number) => childrenSet.add(c)));
    const roots = nodes.map((_n: any, i: number) => i).filter((i: number) => !childrenSet.has(i));
    const walk = (idx: number, parent: M4) => {
      const n = nodes[idx];
      const m = m4mul(parent, nodeMatrix(n));
      if (n.mesh !== undefined && json.meshes?.[n.mesh]) for (const p of json.meshes[n.mesh].primitives || []) emitPrimitive(p, m);
      for (const c of n.children || []) walk(c, m);
    };
    (roots.length ? roots : [0]).forEach((r) => walk(r, I4()));
  } else {
    for (const mesh of json.meshes || []) for (const p of mesh.primitives || []) emitPrimitive(p, I4());
  }
  return finalize({ positions: outP, normals: outN, uvs: outUV, colors: outC, triangles: tris, triMat, materials, twoSided: allTwo });
}

export async function parseModelFile(name: string, bytes: Uint8Array, open: OpenEntry): Promise<ModelMesh> {
  const slash = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'));
  const dir = slash >= 0 ? name.slice(0, slash + 1) : '';
  const lower = name.toLowerCase();
  if (lower.endsWith('.obj')) return parseObj(new TextDecoder().decode(bytes), open, dir);
  return parseGltf(bytes, open, dir);
}
