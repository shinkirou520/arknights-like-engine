/**
 * Minimal game server: content CRUD, image uploads, icon lookup and clear records.
 *   dev:  tsx server/index.ts --dev   (Vite middleware, HMR, one port)
 *   prod: tsx server/index.ts         (serves dist/ with gzip + caching)
 * Env: PORT (default 5173), HOST (default 127.0.0.1), DATA_DIR (default ./data)
 */
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { ContentKind } from '../src/data/registry';
import { runTurn, type TurnRequest } from '../src/ai/protocols';
import { iconSvg, searchIcons } from './icons';
import { SnapshotStore } from './snapshots';
import { AssetStore, ContentStore, MAX_ASSET_BYTES, RecordStore, validId } from './store';

const ROOT = resolve(import.meta.dirname, '..');
const DEV = process.argv.includes('--dev');
const PORT = Number(process.env.PORT ?? 5173);
const HOST = process.env.HOST ?? '127.0.0.1';
const DATA = resolve(process.env.DATA_DIR ?? join(ROOT, 'data'));
const DIST = join(ROOT, 'dist');

const content = new ContentStore(DATA);
content.watch();
const assets = new AssetStore(join(DATA, 'assets'));
const records = new RecordStore(join(DATA, 'records.json'));
const snapshots = new SnapshotStore(DATA, content, join(DATA, 'assets'));

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ico': 'image/x-icon',
};
const COMPRESSIBLE = /^(text\/|application\/json|image\/svg)/;

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: string[],
  ) {
    super(message);
  }
}

function send(req: IncomingMessage, res: ServerResponse, status: number, body: string | Buffer, type: string, headers: Record<string, string> = {}): void {
  let buf = typeof body === 'string' ? Buffer.from(body) : body;
  const h: Record<string, string> = { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', ...headers };
  if (buf.length > 1024 && COMPRESSIBLE.test(type) && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
    buf = gzipSync(buf);
    h['Content-Encoding'] = 'gzip';
    h['Vary'] = 'Accept-Encoding';
  }
  h['Content-Length'] = String(buf.length);
  res.writeHead(status, h);
  res.end(req.method === 'HEAD' ? undefined : buf);
}

function json(req: IncomingMessage, res: ServerResponse, status: number, data: unknown, headers: Record<string, string> = {}): void {
  send(req, res, status, typeof data === 'string' ? data : JSON.stringify(data), 'application/json; charset=utf-8', {
    'Cache-Control': 'no-store',
    ...headers,
  });
}

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((ok, fail) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        fail(new HttpError(413, `请求体超过 ${Math.round(limit / 1024)}KB`));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => ok(Buffer.concat(chunks)));
    req.on('error', fail);
  });
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  try {
    return JSON.parse((await readBody(req, 2 * 1024 * 1024)).toString('utf8'));
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, `JSON 解析失败：${(err as Error).message}`);
  }
}

const KINDS: Record<string, ContentKind> = { operator: 'operator', operators: 'operator', enemy: 'enemy', enemies: 'enemy', level: 'level', levels: 'level' };

/** Returns true if the request was an API/asset request and has been answered. */
async function api(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const p = url.pathname;
  const m = req.method ?? 'GET';

  if (p === '/api/health') {
    json(req, res, 200, { ok: true, dev: DEV });
    return true;
  }

  if (p === '/api/content' && (m === 'GET' || m === 'HEAD')) {
    const etag = `"c${content.version}"`;
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ETag: etag }).end();
      return true;
    }
    json(req, res, 200, content.json(), { ETag: etag, 'Cache-Control': 'no-cache' });
    return true;
  }

  let match = /^\/api\/content\/([a-z]+)\/([^/]+)$/.exec(p);
  if (match) {
    const kind = KINDS[match[1]];
    const id = decodeURIComponent(match[2]);
    if (!kind || !validId(id)) throw new HttpError(400, '无效的类型或 id');
    if (m === 'PUT') {
      const r = content.put(kind, id, await readJson(req));
      if (!r.ok) throw new HttpError(422, '内容校验失败', r.errors);
      json(req, res, 200, { ok: true, source: r.source, version: content.version });
    } else if (m === 'DELETE') {
      if (!content.remove(kind, id)) throw new HttpError(404, '不存在');
      json(req, res, 200, { ok: true, version: content.version });
    } else throw new HttpError(405, 'method not allowed');
    return true;
  }

  if (p === '/api/assets') {
    if (m === 'GET') json(req, res, 200, assets.list());
    else if (m === 'POST') {
      const r = assets.save(await readBody(req, MAX_ASSET_BYTES + 1));
      if ('error' in r) throw new HttpError(400, r.error);
      json(req, res, 201, { name: r.name, url: `/assets/${r.name}` });
    } else throw new HttpError(405, 'method not allowed');
    return true;
  }

  match = /^\/api\/assets\/([^/]+)$/.exec(p);
  if (match && m === 'DELETE') {
    if (!assets.remove(match[1])) throw new HttpError(404, '不存在');
    json(req, res, 200, { ok: true });
    return true;
  }

  match = /^\/assets\/([^/]+)$/.exec(p);
  if (match && (m === 'GET' || m === 'HEAD')) {
    const file = assets.path(match[1]);
    if (!file) throw new HttpError(404, 'not found');
    // Uploaded SVGs are untrusted: never let them run script if opened directly.
    send(req, res, 200, readFileSync(file), MIME[extname(file)] ?? 'application/octet-stream', {
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    });
    return true;
  }

  if (p === '/api/icons/search') {
    json(req, res, 200, searchIcons(url.searchParams.get('q') ?? '', Math.min(500, Number(url.searchParams.get('limit') ?? 120))));
    return true;
  }

  match = /^\/api\/icons\/game-icons\/([a-z0-9-]+)\.svg$/.exec(p);
  if (match) {
    const svg = iconSvg(match[1], url.searchParams.get('color') ?? undefined);
    if (!svg) throw new HttpError(404, 'unknown icon');
    send(req, res, 200, svg, 'image/svg+xml', { 'Cache-Control': 'public, max-age=86400' });
    return true;
  }

  if (p === '/api/snapshots') {
    if (m === 'GET') json(req, res, 200, snapshots.list());
    else if (m === 'POST') {
      const body = (await readJson(req)) as { name?: unknown; client?: unknown; replaceOldest?: unknown };
      const client = body.client && typeof body.client === 'object' ? (body.client as Record<string, unknown>) : {};
      const r = snapshots.create(String(body.name ?? ''), client, body.replaceOldest === true);
      if ('error' in r) json(req, res, 409, r);
      else json(req, res, 201, r);
    } else throw new HttpError(405, 'method not allowed');
    return true;
  }

  if (p === '/api/snapshots/undo' && m === 'POST') {
    const r = snapshots.undo();
    if ('error' in r) throw new HttpError(404, r.error);
    json(req, res, 200, { ok: true, client: r.client, version: content.version });
    return true;
  }

  match = /^\/api\/snapshots\/([^/]+)(\/restore)?$/.exec(p);
  if (match) {
    const id = decodeURIComponent(match[1]);
    if (match[2] && m === 'POST') {
      const body = (await readJson(req)) as { client?: unknown };
      const r = snapshots.restore(id, body.client && typeof body.client === 'object' ? (body.client as Record<string, unknown>) : {});
      if ('error' in r) throw new HttpError(404, r.error);
      json(req, res, 200, { ok: true, client: r.client, version: content.version });
    } else if (!match[2] && m === 'DELETE') {
      if (!snapshots.remove(id)) throw new HttpError(404, '快照不存在');
      json(req, res, 200, { ok: true });
    } else if (!match[2] && m === 'PATCH') {
      const body = (await readJson(req)) as { name?: unknown };
      const meta = snapshots.rename(id, String(body.name ?? ''));
      if (!meta) throw new HttpError(404, '快照不存在');
      json(req, res, 200, meta);
    } else throw new HttpError(405, 'method not allowed');
    return true;
  }

  if (p === '/api/records') {
    if (m !== 'GET') throw new HttpError(405, 'method not allowed');
    json(req, res, 200, records.all());
    return true;
  }

  match = /^\/api\/records\/([^/]+)$/.exec(p);
  if (match && m === 'POST') {
    const id = decodeURIComponent(match[1]);
    if (!validId(id)) throw new HttpError(400, '无效的关卡 id');
    const body = (await readJson(req)) as { won?: unknown; stars?: unknown; time?: unknown };
    const r = records.add(id, { won: body.won === true, stars: Number(body.stars) || 0, time: Number(body.time) || 0 });
    json(req, res, 200, r);
    return true;
  }

  if (p === '/api/ai/turn' && m === 'POST') {
    // Relay one model turn to the configured provider (avoids browser CORS; the key stays local).
    // It forwards to a client-chosen URL, so only local clients may use it unless explicitly allowed.
    const remote = req.socket.remoteAddress ?? '';
    if (!/^(127\.|::1$|::ffff:127\.)/.test(remote) && process.env.ALLOW_REMOTE_AI !== '1') {
      throw new HttpError(403, 'AI 转发只允许本机访问（设置 ALLOW_REMOTE_AI=1 可放开）');
    }
    let body: TurnRequest;
    try {
      body = JSON.parse((await readBody(req, 8 * 1024 * 1024)).toString('utf8')) as TurnRequest;
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(400, 'JSON 解析失败');
    }
    if (!body?.config || !Array.isArray(body.messages) || !Array.isArray(body.tools)) throw new HttpError(400, '请求格式错误');
    try {
      json(req, res, 200, await runTurn(body, AbortSignal.timeout(300_000)));
    } catch (err) {
      json(req, res, 502, { error: (err as Error).message });
    }
    return true;
  }

  if (p.startsWith('/api/')) throw new HttpError(404, 'unknown endpoint');
  return false;
}

// ---------------------------------------------------------------------------
// Static files (production)
// ---------------------------------------------------------------------------

const staticCache = new Map<string, { raw: Buffer; gz: Buffer | null; type: string; mtime: number }>();

function serveStatic(req: IncomingMessage, res: ServerResponse, url: URL): void {
  let rel = decodeURIComponent(url.pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  const file = normalize(join(DIST, rel));
  if (!file.startsWith(DIST) || !existsSync(file) || !statSync(file).isFile()) {
    send(req, res, 404, 'Not found', 'text/plain; charset=utf-8');
    return;
  }
  const st = statSync(file);
  const type = MIME[extname(file)] ?? 'application/octet-stream';
  const hashed = rel.startsWith('/assets/') || rel.includes('/files/');
  const headers = { 'Cache-Control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache', 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' };
  if (st.size > 4 * 1024 * 1024) {
    res.writeHead(200, { ...headers, 'Content-Length': String(st.size) });
    createReadStream(file).pipe(res);
    return;
  }
  let entry = staticCache.get(file);
  if (!entry || entry.mtime !== st.mtimeMs) {
    const raw = readFileSync(file);
    entry = { raw, gz: COMPRESSIBLE.test(type) && raw.length > 1024 ? gzipSync(raw, { level: 9 }) : null, type, mtime: st.mtimeMs };
    staticCache.set(file, entry);
  }
  const gzip = entry.gz && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''));
  const body = gzip ? entry.gz! : entry.raw;
  res.writeHead(200, { ...headers, 'Content-Length': String(body.length), ...(gzip ? { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' } : {}) });
  res.end(req.method === 'HEAD' ? undefined : body);
}

// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  let viteMiddlewares: ((req: IncomingMessage, res: ServerResponse, next: () => void) => void) | null = null;
  if (DEV) {
    const { createServer: createVite } = await import('vite');
    // Content is served by the API in this mode; don't let saves under data/ trigger page reloads.
    const vite = await createVite({ root: ROOT, server: { middlewareMode: true, watch: { ignored: ['**/data/**'] } }, appType: 'mpa' });
    viteMiddlewares = vite.middlewares;
  } else if (!existsSync(join(DIST, 'index.html'))) {
    console.error('dist/ 不存在：请先运行 npm run build，或用 npm run dev 启动开发模式');
    process.exit(1);
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    try {
      if (await api(req, res, url)) return;
      if (viteMiddlewares) {
        viteMiddlewares(req, res, () => send(req, res, 404, 'Not found', 'text/plain; charset=utf-8'));
      } else serveStatic(req, res, url);
    } catch (err) {
      if (res.headersSent) return res.destroy();
      if (err instanceof HttpError) json(req, res, err.status, { error: err.message, details: err.details });
      else {
        console.error(err);
        json(req, res, 500, { error: '服务器内部错误' });
      }
    }
  });
  server.listen(PORT, HOST, () => {
    console.log(`方舟战斗引擎 ${DEV ? '[dev]' : ''} → http://${HOST}:${PORT}  (data: ${DATA})`);
  });
}

void main();
