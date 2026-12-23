// Static files: what is served, and that nothing outside public/ or behind the login leaks.
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { makeRepo } from '../support/make-repo.mjs';
import { send, startServer, tempDir } from './helpers.mjs';

const SECRET = 'made-up secret';
const INDEX = '<!doctype html><title>Zażółć</title>\n';
const PUBLIC_FILES = {
  'index.html': INDEX,
  'app.mjs': 'export const answer = 42;\n',
  'css/site.css': 'body { margin: 0 }\n',
  'img/icons/dot.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>\n',
  'with space.html': '<p>space</p>\n',
};
const SECRET_FILES = ['secret.txt', 'public-secret/secret.txt', 'outside/secret.txt'];

function write(root, path, content) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

/** A server whose public/ has secret files next to it. */
async function serveSite(t, options) {
  const dir = tempDir(t);
  const publicDir = join(dir, 'public');
  for (const [path, content] of Object.entries(PUBLIC_FILES)) write(publicDir, path, content);
  for (const path of SECRET_FILES) write(dir, path, SECRET);
  return { dir, publicDir, ...await startServer(t, { publicDir, ...options }) };
}

function assertNotFound(reply, dir, path) {
  assert.equal(reply.status, 404, `${path} gave ${reply.status}`);
  assert.equal(reply.json?.error.code, 'not_found', path);
  assert.ok(!reply.text.includes(dir), `${path} reveals a path on the server`);
}

function assertRefused(reply, dir, path) {
  assert.ok([400, 404].includes(reply.status), `${path} gave ${reply.status}`);
  assert.ok(!reply.text.includes(SECRET), `${path} reveals the secret`);
  assert.ok(!reply.text.includes(dir), `${path} reveals a path on the server`);
}

test('files are served without a cookie, with the right type and content', async (t) => {
  const { port } = await serveSite(t);
  const expected = [
    ['/', 'index.html', 'text/html; charset=utf-8'],
    ['/index.html', 'index.html', 'text/html; charset=utf-8'],
    ['/app.mjs', 'app.mjs', 'text/javascript; charset=utf-8'],
    ['/css/site.css', 'css/site.css', 'text/css; charset=utf-8'],
    ['/img/icons/dot.svg', 'img/icons/dot.svg', 'image/svg+xml'],
    ['/with%20space.html', 'with space.html', 'text/html; charset=utf-8'],
  ];
  for (const [path, file, type] of expected) {
    const reply = await send(port, { path });
    assert.equal(reply.status, 200, path);
    assert.equal(reply.text, PUBLIC_FILES[file], path);
    assert.equal(reply.headers['content-type'], type, path);
    assert.equal(reply.headers['content-length'], String(Buffer.byteLength(PUBLIC_FILES[file])), path);
    assert.equal(reply.headers['x-content-type-options'], 'nosniff', path);
  }
});

test('HEAD gives the headers of GET and no body', async (t) => {
  const { port } = await serveSite(t);
  for (const path of ['/', '/css/site.css', '/missing.html']) {
    const { date: _, ...expected } = (await send(port, { path })).headers;
    const reply = await send(port, { method: 'HEAD', path });
    const { date: __, ...headers } = reply.headers;
    assert.equal(reply.status, path === '/missing.html' ? 404 : 200, path);
    assert.equal(reply.text, '', path);
    assert.deepEqual(headers, expected, path);
  }
});

test('the query string is ignored', async (t) => {
  const { port } = await serveSite(t);
  for (const path of ['/?', '/?a=1', '/index.html?v=2', '/index.html?/../../secret.txt', '/index.html?%zz', '/?a=/api/repos']) {
    const reply = await send(port, { path });
    assert.equal(reply.status, 200, path);
    assert.equal(reply.text, INDEX, path);
  }
});

test('missing files and directories give 404', async (t) => {
  const { port, dir } = await serveSite(t);
  for (const path of ['/missing.html', '/css/missing.css', '/no/such/dir/', '/css', '/css/', '/img/icons', '/index.html/', '/index.html/x', '/index.html%3Fa']) {
    assertNotFound(await send(port, { path }), dir, path);
  }
});

test('without a public directory pages give 404 and the API still works', async (t) => {
  const { dir, publicDir, port, get } = await serveSite(t);
  rmSync(publicDir, { recursive: true });
  for (const path of ['/', '/index.html', '/../secret.txt']) {
    assertNotFound(await send(port, { path }), dir, path);
  }
  assert.equal((await get('/api/repos')).status, 200);
});

test('no path leads out of the public directory', async (t) => {
  const { port, dir } = await serveSite(t);
  const paths = [
    '/../secret.txt',
    '/css/../../secret.txt',
    '/css/../../../../../../../../../../etc/passwd',
    '/..%2fsecret.txt',
    '/..%2Fsecret.txt',
    '/%2e%2e/secret.txt',
    '/%2E%2E%2Fsecret.txt',
    '/.%2e/secret.txt',
    '/css/%2e%2e/%2e%2e/secret.txt',
    '/%252e%252e/secret.txt',
    '/%252e%252e%252fsecret.txt',
    '/..\\secret.txt',
    '/..%5csecret.txt',
    '/css\\..\\..\\secret.txt',
    '/%c0%ae%c0%ae/secret.txt',
    '/....//secret.txt',
    '/..;/secret.txt',
    '/../public-secret/secret.txt',
    '/..%2fpublic-secret%2fsecret.txt',
    '/%2e%2e/public-secret/secret.txt',
    '/-secret/secret.txt',
    '/..',
    '/../',
    '/../secret.txt?x=1',
    '../secret.txt',
    `${dir}/secret.txt`,
    `/${dir}/secret.txt`,
    `/${encodeURIComponent(`${dir}/secret.txt`)}`,
    `//..${dir}/secret.txt`,
    `file://${dir}/secret.txt`,
    '//etc/passwd',
    '/%2fetc%2fpasswd',
    '//../secret.txt',
  ];
  for (const path of paths) assertRefused(await send(port, { path }), dir, path);
});

test('links inside the public directory do not lead out of it', async (t) => {
  const { port, dir, publicDir } = await serveSite(t);
  symlinkSync(join(dir, 'secret.txt'), join(publicDir, 'absolute.txt'));
  symlinkSync('../secret.txt', join(publicDir, 'relative.txt'));
  symlinkSync('../public-secret/secret.txt', join(publicDir, 'sibling.txt'));
  symlinkSync('../outside', join(publicDir, 'folder'));
  symlinkSync('absolute.txt', join(publicDir, 'chain.txt'));
  symlinkSync('loop.txt', join(publicDir, 'loop.txt'));
  for (const path of ['/absolute.txt', '/relative.txt', '/sibling.txt', '/folder/secret.txt', '/chain.txt', '/loop.txt']) {
    assertRefused(await send(port, { path }), dir, path);
  }
});

test('bad percent-encoding and NUL bytes are refused and the server keeps working', async (t) => {
  const { port, dir, logs } = await serveSite(t);
  for (const path of ['/%', '/%2', '/%zz', '/index.html%', '/%ff', '/%e0%a4%a', '/index.html%00', '/index.html%00.css', '/%00', '/..%00/secret.txt', '/../secret.txt%00.html']) {
    assertRefused(await send(port, { path }), dir, path);
  }
  assert.equal((await send(port, { path: '/' })).status, 200);
  assert.deepEqual(logs, []);
});

test('disguised API paths reveal nothing without a cookie', async (t) => {
  const repo = tempDir(t);
  const { last } = makeRepo(repo);
  const { port, origin, get } = await serveSite(t, { repos: [{ name: 'demo', path: repo }] });

  // The same data is there for a session, so a refusal below is not just an empty answer.
  assert.match((await get('/api/repos')).text, /demo/);
  assert.match((await get(`/api/repos/demo/files/${last}`)).text, /README\.md/);

  const paths = [
    '/api', '/api/', '/api?/login', '/api/repos?x=/api/login', '/api/repos/', '/api//repos', '/api/./repos',
    '/api/login/../repos', '/api/login%2f..%2frepos', '/api/login/', '/api/login?x', '/api/%72epos', '/api/repos%00',
    '/API/repos', '/Api/repos', '/api/REPOS', '/%61pi/repos', '/%61%70%69/repos', '/%41PI/repos', '/%2561pi/repos',
    '/api%2frepos', '/api%2Frepos', '/%2fapi/repos', '//api/repos', '///api/repos', '/./api/repos', '/../api/repos',
    '/css/../api/repos', '/css/..%2fapi/repos', '/%2e/api/repos', '/api\\repos', '/\\api/repos', '/api;x/repos', '/api%20/repos',
    'api/repos', `${origin}/api/repos`, `${origin}//api/repos`,
    ...['/api', '/API', '/%61pi', '//api', '/./api', '/css/../api', '/api/login/..'].flatMap((api) => [
      `${api}/repos/demo/versions`,
      `${api}/repos/demo/files/${last}`,
      `${api}/repos/demo/compare/${last}/${last}`,
      `${api}/repos/demo/refresh`,
    ]),
  ];
  for (const path of paths) {
    for (const method of ['GET', 'HEAD', 'POST', 'PUT']) {
      const reply = await send(port, { method, path, headers: { origin } });
      const label = `${method} ${path}`;
      assert.ok([400, 401, 404].includes(reply.status), `${label} gave ${reply.status}`);
      assert.doesNotMatch(reply.text, /demo|README|refreshedAt/, label);
      assert.equal(reply.headers['set-cookie'], undefined, label);
    }
  }
});
