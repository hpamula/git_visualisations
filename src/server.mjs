// HTTP: request checks, the API and the static files of the interface.
import { createServer as createHttpServer } from 'node:http';
import { readFile, realpath } from 'node:fs/promises';
import { extname, join, sep } from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { createAuth } from './auth.mjs';
import { mostPopular } from './extensions.mjs';

const MAX_BODY_BYTES = 4096;
const MIN_GZIP_BYTES = 4096; // shorter answers go as they are
const MAX_EXTENSIONS = 5;
const compress = promisify(gzip);
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i;

const SECURITY_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:",
    "connect-src 'self'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

const CONTENT_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

class HttpError extends Error {
  constructor(status, code, message, headers = {}) {
    super(message);
    Object.assign(this, { status, code, headers });
  }
}

const badRequest = (message, headers) => new HttpError(400, 'bad_request', message, headers);
const forbidden = (message) => new HttpError(403, 'forbidden', message);
const notFound = (message) => new HttpError(404, 'not_found', message);

/** Refuses other sites, including pages on another local port and rebound DNS names. */
function checkOrigin(req, isApi) {
  const host = req.headers.host ?? '';
  if (!LOCAL_HOST.test(host)) throw forbidden('Unexpected Host header');
  if (req.method === 'POST' && req.headers.origin?.toLowerCase() !== `http://${host.toLowerCase()}`) {
    throw forbidden('Unexpected Origin header');
  }
  const site = req.headers['sec-fetch-site'];
  if (isApi && site !== undefined && site !== 'same-origin' && site !== 'none') {
    throw forbidden('Cross-site request');
  }
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw badRequest('Request body is too large', { Connection: 'close' });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function passwordFrom(body) {
  let password;
  try {
    ({ password } = JSON.parse(body));
  } catch {
    // Handled below, together with a missing field.
  }
  if (typeof password !== 'string') throw badRequest('Expected {"password": "..."}');
  return password;
}

async function readStatic(publicDir, pathname) {
  let path;
  try {
    path = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
    const root = await realpath(publicDir);
    const file = await realpath(join(root, path)); // follows links, so they cannot lead outside
    if (!file.startsWith(root + sep)) throw new Error('outside');
    return {
      status: 200,
      body: await readFile(file),
      headers: {
        'Content-Type': CONTENT_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
        'Cache-Control': 'no-cache',
      },
    };
  } catch {
    throw notFound('No such file');
  }
}

const json = (value) => ({ status: 200, body: JSON.stringify(value) });

/**
 * @param {{repos: {id, name, repository}[], password: string, publicDir: string,
 *   log?: (line: string) => void, now?: () => number}} options
 * @returns {import('node:http').Server} not listening yet
 */
export function createServer({ repos, password, publicDir, log = () => {}, now }) {
  const auth = createAuth(password, { now });
  const byId = new Map(repos.map((repo) => [repo.id, repo.repository]));

  async function login(req) {
    const body = await readBody(req);
    const wait = auth.retryAfter();
    if (wait) throw new HttpError(429, 'too_many_attempts', 'Too many attempts', { 'Retry-After': String(wait) });
    if (!auth.checkPassword(passwordFrom(body))) throw new HttpError(401, 'bad_password', 'Wrong password');
    return { status: 204, headers: { 'Set-Cookie': auth.sessionCookie() } };
  }

  /** Of these repositories together, or of all. One that cannot be read does not spoil the ranking of the others. */
  async function extensions(ids) {
    if (!ids.every((id) => byId.has(id))) throw notFound('No such repository');
    const chosen = ids.length ? [...new Set(ids)].map((id) => byId.get(id)) : repos.map(({ repository }) => repository);
    const shares = await Promise.all(chosen.map((repository) => repository.extensionShares().catch((error) => {
      log(error.message);
      return new Map();
    })));
    return json({ extensions: mostPopular(shares, MAX_EXTENSIONS) });
  }

  async function refresh(req, repository) {
    await readBody(req);
    try {
      return json(await repository.refresh());
    } catch (error) {
      if (!error.network) throw error;
      log(error.message);
      throw new HttpError(502, 'fetch_failed', 'Could not fetch from the remote');
    }
  }

  async function api(req, pathname, query, signal) {
    const route = `${req.method} ${pathname}`;
    if (route === 'POST /api/login') return login(req);
    if (!auth.hasSession(req.headers.cookie)) throw new HttpError(401, 'unauthorized', 'Log in first');
    if (route === 'GET /api/repos') return json({ repos: repos.map(({ id, name }) => ({ id, name })) });
    if (route === 'GET /api/extensions') return extensions(query.getAll('repo'));

    const match = pathname.match(/^\/api\/repos\/([^/]+)\/(.+)$/);
    const repository = match && byId.get(match[1]);
    if (!repository) throw notFound('No such repository');
    const [action, ...shas] = match[2].split('/');
    switch (`${req.method} ${action} ${shas.length}`) {
      case 'POST refresh 0':
        return refresh(req, repository);
      case 'GET sizes 0':
        return json(await repository.versionSizes());
      case 'GET history 0':
        return json(await repository.fileHistory());
      case 'GET versions 0':
        return json(await repository.versions());
      case 'GET files 1': {
        const files = await repository.files(shas[0], signal);
        if (!files) throw notFound('No such version');
        return json(files);
      }
      default:
        throw notFound('No such endpoint');
    }
  }

  async function respond(req, signal) {
    const [pathname, query = ''] = req.url.split('?', 2);
    const isApi = pathname === '/api' || pathname.startsWith('/api/');
    checkOrigin(req, isApi);
    if (isApi) return api(req, pathname, new URLSearchParams(query), signal);
    if (req.method !== 'GET' && req.method !== 'HEAD') throw badRequest('Method not supported');
    return readStatic(publicDir, pathname);
  }

  return createHttpServer(async (req, res) => {
    const closed = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) closed.abort(); // the client left without its answer
    });
    let reply;
    try {
      reply = await respond(req, closed.signal);
    } catch (error) {
      const known = error instanceof HttpError;
      if (!known) log(error.stack ?? String(error));
      const { status, code, message, headers } = known ? error : new HttpError(500, 'internal', 'Internal error');
      reply = { status, body: JSON.stringify({ error: { code, message } }), headers };
    }
    const { status, headers } = reply;
    let body = Buffer.from(reply.body ?? '');
    // The way to the browser is often a tunnel, and long lists get several times shorter.
    const isZipped = body.length >= MIN_GZIP_BYTES && /\bgzip\b/.test(req.headers['accept-encoding']);
    if (isZipped) body = await compress(body, { level: 1 });
    res.writeHead(status, {
      ...SECURITY_HEADERS,
      'Cache-Control': 'no-store',
      ...(status === 204 ? {} : {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': body.length,
      }),
      ...(isZipped ? { 'Content-Encoding': 'gzip' } : {}),
      ...headers,
    });
    res.end(body);
  });
}
