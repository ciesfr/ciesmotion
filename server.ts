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
    const headers: Record<string, string> = {
      'content-type': MIME[ext] || 'application/octet-stream',
      'cache-control': ext === '.html' || ext === '.js' ? 'no-cache' : 'public, max-age=60',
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
