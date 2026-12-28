import { readZip } from './src/zip';
import { join, normalize, extname } from 'path';
import { existsSync, statSync } from 'fs';

const PORT = Number(process.env.PORT || 8000);
const PUBLIC = join(import.meta.dir, 'public');
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36 AMTemplateStudio/1.0';
const MAX_BYTES = 256 * 1024 * 1024;
const gzipCache = new Map<string, Uint8Array>();

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
};

function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase();
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80')) return true;
  const m = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)) return true;
  }
  return false;
}

function assertPublicUrl(u: URL): URL {
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Only http(s) links are supported');
  if (u.username || u.password) throw new Error('Links with credentials are not supported');
  if (u.port && u.port !== '80' && u.port !== '443') throw new Error('Only standard web ports are allowed');
  if (isPrivateHost(u.hostname)) throw new Error('Private or local hosts are not allowed');
  return u;
}

async function fetchChecked(u: URL): Promise<Response> {
  assertPublicUrl(u);
  const res = await fetch(u, { redirect: 'manual', headers: { 'user-agent': UA, accept: '*/*' }, signal: AbortSignal.timeout(20000) });
  return res;
}

async function resolveProject(raw: string): Promise<Response> {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return new Response('Invalid link', { status: 400 });
  }
  try {
    assertPublicUrl(url);
  } catch (e) {
    return new Response((e as Error).message, { status: 400 });
  }

  // Follow short-link redirects manually (alight.link -> alight.page.link -> alightcreative.com/am/share/...).
  const isAlightShort = url.hostname === 'alight.link' || url.hostname === 'alight.page.link';
  if (isAlightShort) {
    let cur = url;
    for (let i = 0; i < 8; i++) {
      const res = await fetchChecked(cur);
      const loc = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && loc) {
        cur = assertPublicUrl(new URL(loc, cur));
        continue;
      }
      url = cur;
      break;
    }
  }

  // Alight Motion share page -> deterministic Firebase Storage package URL (mirrors AbsentMotion's ProjectLink.kt).
  const share = url.pathname.match(/^\/am\/(share\/u\/[A-Za-z0-9_-]{1,128}\/p\/[A-Za-z0-9_-]{1,128})\/?$/);
  if ((url.hostname === 'alightcreative.com' || url.hostname === 'www.alightcreative.com') && share) {
    const object = share[1].replace(/\//g, '%2F') + '%2Fprojectfiles.zip';
    url = new URL(`https://firebasestorage.googleapis.com/v0/b/alight-creative.appspot.com/o/${object}?alt=media`);
  }

  let res: Response | null = null;
  let cur = url;
  for (let i = 0; i < 6; i++) {
    const r = await fetchChecked(cur);
    if (r.status >= 300 && r.status < 400) {
      const loc = r.headers.get('location');
      if (!loc) { res = r; break; }
      cur = assertPublicUrl(new URL(loc, cur));
      continue;
    }
    res = r;
    break;
  }
  if (!res) return new Response('Too many redirects', { status: 400 });
  if (!res.ok) {
    return new Response(`Upstream returned ${res.status}${res.status === 404 ? ' (project not found or link expired)' : ''}`, { status: 502 });
  }
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/xhtml')) {
    return new Response('That link is a web page, not an Alight Motion project package', { status: 422 });
  }
  const len = Number(res.headers.get('content-length') || 0);
  if (len > MAX_BYTES) return new Response('Project package is too large (max 256 MB)', { status: 413 });
  const buf = await res.arrayBuffer();
  if (buf.byteLength > MAX_BYTES) return new Response('Project package is too large (max 256 MB)', { status: 413 });
  const sig = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
  if (!(sig[0] === 0x50 && sig[1] === 0x4b)) {
    return new Response('Link did not return a .zip project package', { status: 422 });
  }
  return new Response(buf, {
    headers: {
      'content-type': 'application/zip',
      'access-control-allow-origin': '*',
      'cache-control': 'no-store',
    },
  });
}

const fontCache = new Map<string, { body: ArrayBuffer; type: string }>();
async function resolveFont(family: string, weight: number, italic: boolean): Promise<{ body: ArrayBuffer; type: string }> {
  const key = `${family.toLowerCase()}|${weight}|${italic ? 1 : 0}`;
  const hit = fontCache.get(key);
  if (hit) return hit;
  const spec = encodeURIComponent(family).replace(/%20/g, '+').replace(/'/g, '%27') + ':' + weight + (italic ? 'italic' : '');
  const cssRes = await fetch(`https://fonts.googleapis.com/css?family=${spec}`, {
    headers: { 'user-agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(12000),
  });
  if (!cssRes.ok) throw new Error(`Google Fonts CSS returned ${cssRes.status}`);
  const css = await cssRes.text();
  const m = css.match(/src:\s*url\(([^)]+)\)/);
  if (!m) throw new Error('Font file not found in Google Fonts response');
  const fontUrl = new URL(m[1]);
  if (fontUrl.protocol !== 'https:' || !fontUrl.hostname.endsWith('gstatic.com')) throw new Error('Unexpected font host');
  const fontRes = await fetch(fontUrl, { signal: AbortSignal.timeout(12000) });
  if (!fontRes.ok) throw new Error(`Font download returned ${fontRes.status}`);
  const body = await fontRes.arrayBuffer();
  const type = fontUrl.pathname.toLowerCase().endsWith('.otf') ? 'font/otf' : 'font/ttf';
  const entry = { body, type };
  fontCache.set(key, entry);
  return entry;
}

type FontFileHit = { body: Uint8Array; type: string };
const importedFontCache = new Map<string, FontFileHit>();
const importedFontInflight = new Map<string, Promise<FontFileHit | null>>();

const FONT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const KNOWN_DAFONT_SLUGS: Record<string, string> = {
  'extenda-80-peta-trial.ttf': 'extenda',
  'the philadelphia story.ttf': 'the_philadelphia_story',
  'westayscript.ttf': 'westayscript',
  'jimmy collins demo version.ttf': 'jimmy_collins',
};

const KNOWN_DIRECT_TTF: Record<string, string> = {
  'cool.ttf': 'https://db.onlinewebfonts.com/t/48dc79e52c499c5472d147dadbf2567a.ttf',
};

function fontMime(b: Uint8Array): string | null {
  if (b.length < 5000) return null;
  if (b[0] === 0x00 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x00) return 'font/ttf';
  const tag = String.fromCharCode(b[0], b[1], b[2], b[3]);
  if (tag === 'OTTO') return 'font/otf';
  if (tag === 'ttcf') return 'font/collection';
  if (tag === 'wOFF') return 'font/woff';
  if (tag === 'wOF2') return 'font/woff2';
  return null;
}

async function fetchBytes(url: string, referer?: string): Promise<Uint8Array | null> {
  try {
    const u = new URL(url);
    const okHosts = ['dl.dafont.com', 'www.dafont.com', 'files.dafonttop.com', 'db.onlinewebfonts.com'];
    if (u.protocol !== 'https:' || !okHosts.includes(u.hostname)) return null;
    const r = await fetch(u.toString(), {
      headers: { 'user-agent': FONT_UA, ...(referer ? { referer } : {}) },
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) return null;
    return new Uint8Array(await r.arrayBuffer());
  } catch { return null; }
}

const normFontName = (s: string) => s.toLowerCase().replace(/\.(ttf|otf)$/i, '').replace(/[^a-z0-9]/g, '');

async function fontFromDafontZip(slug: string, wantName: string): Promise<FontFileHit | null> {
  if (!/^[a-z0-9_-]+$/.test(slug)) return null;
  const zipBytes = await fetchBytes(`https://dl.dafont.com/dl/?f=${encodeURIComponent(slug)}`, 'https://www.dafont.com/');
  if (!zipBytes) return null;
  try {
    const entries = await readZip(zipBytes.buffer.slice(zipBytes.byteOffset, zipBytes.byteOffset + zipBytes.byteLength));
    const fonts: { name: string; data: Uint8Array }[] = [];
    for (const [name, data] of entries) {
      if (/\.(ttf|otf)$/i.test(name)) fonts.push({ name: name.split('/').pop() || name, data });
    }
    const wantBase = normFontName(wantName), wantStem = normFontName(wantName.replace(/\.[^.]+$/, ''));
    const ordered = [
      ...fonts.filter(f => normFontName(f.name) === wantBase),
      ...fonts.filter(f => normFontName(f.name) !== wantBase && normFontName(f.name) === wantStem),
      ...fonts.filter(f => normFontName(f.name) !== wantBase && normFontName(f.name) !== wantStem),
    ];
    for (const f of ordered) {
      const type = fontMime(f.data);
      if (type) return { body: f.data, type };
    }
  } catch {}
  return null;
}

async function resolveImportedFontFile(rawName: string): Promise<FontFileHit | null> {
  const base = rawName.split(/[\\/]/).pop()!.trim();
  const key = base.toLowerCase();
  const cached = importedFontCache.get(key);
  if (cached) return cached;
  if (importedFontInflight.has(key)) return importedFontInflight.get(key)!;
  const job = (async (): Promise<FontFileHit | null> => {
    const remember = (hit: FontFileHit) => {
      if (importedFontCache.size >= 64) importedFontCache.delete(importedFontCache.keys().next().value!);
      importedFontCache.set(key, hit);
      return hit;
    };

    if (KNOWN_DIRECT_TTF[key]) {
      const b = await fetchBytes(KNOWN_DIRECT_TTF[key]);
      if (b) { const type = fontMime(b); if (type) return remember({ body: b, type }); }
    }

    const slugs: string[] = [];
    if (KNOWN_DAFONT_SLUGS[key]) slugs.push(KNOWN_DAFONT_SLUGS[key]);
    const stem = base.replace(/\.(ttf|otf)$/i, '');
    const want = normFontName(stem);
    try {
      const sr = await fetch('https://www.dafont.com/search.php?q=' + encodeURIComponent(stem), { headers: { 'user-agent': FONT_UA }, signal: AbortSignal.timeout(12000) });
      if (sr.ok) {
        const html = await sr.text();
        const found = [...html.matchAll(/href="([a-z0-9_]+)\.font"/g)].map(m => m[1]);
        const uniq = [...new Set(found)];
        uniq.sort((a, b) => {
          const sa = normFontName(a), sb = normFontName(b);
          const ra = sa === want ? 0 : (sa.startsWith(want) || want.startsWith(sa)) ? 1 : 2;
          const rb = sb === want ? 0 : (sb.startsWith(want) || want.startsWith(sb)) ? 1 : 2;
          return ra - rb;
        });
        for (const slug of uniq.slice(0, 4)) if (!slugs.includes(slug)) slugs.push(slug);
      }
    } catch {}

    for (const slug of slugs) {
      const hit = await fontFromDafontZip(slug, base);
      if (hit) return remember(hit);
    }

    try {
      const sr = await fetch('https://www.onlinewebfonts.com/search?q=' + encodeURIComponent(stem.replace(/[-_]+/g, ' ')), { headers: { 'user-agent': FONT_UA }, signal: AbortSignal.timeout(12000) });
      if (sr.ok) {
        const html = await sr.text();
        const hashes = [...new Set([...html.matchAll(/\/download\/([0-9a-f]{24,})/g)].map(x => x[1]))].slice(0, 4);
        for (const h of hashes) {
          const b = await fetchBytes(`https://db.onlinewebfonts.com/t/${h}.ttf`, 'https://www.onlinewebfonts.com/');
          if (b) { const type = fontMime(b); if (type) return remember({ body: b, type }); }
        }
      }
    } catch {}
    return null;
  })();
  importedFontInflight.set(key, job);
  try { return await job; } finally { importedFontInflight.delete(key); }
}

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    const u = new URL(req.url);
    if (u.pathname === '/api/font') {
      const family = (u.searchParams.get('family') || '').trim();
      const weight = Math.round(Number(u.searchParams.get('weight') || 400));
      const italic = u.searchParams.get('italic') === '1' || u.searchParams.get('italic') === 'true';
      if (!/^[A-Za-z0-9 ._'\-]{1,64}$/.test(family)) return new Response('Invalid font family', { status: 400 });
      if (!Number.isFinite(weight) || weight < 100 || weight > 900) return new Response('Invalid font weight', { status: 400 });
      try {
        const font = await resolveFont(family, weight, italic);
        return new Response(font.body, {
          headers: { 'content-type': font.type, 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=86400' },
        });
      } catch (e) {
        return new Response((e as Error).message || 'Font fetch failed', { status: 502 });
      }
    }
    if (u.pathname === '/api/fontfile') {
      if (req.method !== 'GET') return new Response('Method not allowed', { status: 405 });
      const name = (u.searchParams.get('name') || '').trim();
      if (!name || name.length > 128 || /[\0-\x1f]/.test(name)) return new Response('Invalid font name', { status: 400 });
      const font = await resolveImportedFontFile(name);
      if (!font) return new Response('Font not found', { status: 404, headers: { 'access-control-allow-origin': '*' } });
      return new Response(font.body, {
        headers: { 'content-type': font.type, 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=86400' },
      });
    }
    if (u.pathname === '/api/resolve') {
      if (req.method !== 'GET') return new Response('Method not allowed', { status: 405 });
      const target = u.searchParams.get('url');
      if (!target) return new Response('Missing url parameter', { status: 400 });
      try {
        return await resolveProject(target);
      } catch (e) {
        const msg = (e as Error).name === 'TimeoutError' || (e as Error).name === 'AbortError'
          ? 'Upstream timed out' : ((e as Error).message || 'Failed to fetch link');
        return new Response(msg, { status: 502 });
      }
    }
    if (u.pathname === '/health') return new Response('ok');
    let rel = decodeURIComponent(u.pathname);
    if (rel === '/') rel = '/index.html';
    const file = normalize(join(PUBLIC, rel));
    if (!file.startsWith(PUBLIC) || !existsSync(file) || !statSync(file).isFile()) {
      return new Response('Not found', { status: 404 });
    }
    const ext = extname(file);
    const versioned = u.searchParams.has('v');
    const cacheControl = versioned && (ext === '.html' || ext === '.js' || ext === '.css')
      ? 'public, max-age=31536000, immutable'
      : ext === '.html' || ext === '.js' ? 'no-cache' : 'public, max-age=60';
    const headers: Record<string, string> = {
      'content-type': MIME[ext] || 'application/octet-stream',
      'cache-control': cacheControl,
    };
    const acceptsGzip = (req.headers.get('accept-encoding') || '').includes('gzip');
    const compressible = ext === '.html' || ext === '.js' || ext === '.css' || ext === '.json' || ext === '.wasm';
    if (acceptsGzip && compressible) {
      const size = statSync(file).size;
      if (size > 4096) {
        const key = file + ':' + size;
        let gz = gzipCache.get(key) as Uint8Array | undefined;
        if (!gz) {
          gz = new Uint8Array(Bun.gzipSync(new Uint8Array(await Bun.file(file).arrayBuffer())));
          gzipCache.set(key, gz);
          if (gzipCache.size > 16) {
            const oldest = gzipCache.keys().next().value;
            if (oldest) gzipCache.delete(oldest);
          }
        }
        headers['content-encoding'] = 'gzip';
        headers['vary'] = 'accept-encoding';
        return new Response(gz, { headers });
      }
    }
    return new Response(Bun.file(file), { headers });
  },
});

console.log(`AM Template Studio running on http://localhost:${server.port}`);
