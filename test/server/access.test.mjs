// Who gets in: password, session cookie, Host, Origin, Sec-Fetch-Site and security headers.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { makeRepo } from '../support/make-repo.mjs';
import { PASSWORD, send, startServer, tempDir } from './helpers.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;
const LOGIN_BODY = JSON.stringify({ password: PASSWORD });
const UNKNOWN_SHA = '0'.repeat(40);
const OTHER_PASSWORD = 'another-made-up-password-9876543210';

const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; "
  + "base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

/** A public directory with one page, and a repository called "demo" without a remote. */
function fixtures(t) {
  const dir = tempDir(t);
  const publicDir = join(dir, 'public');
  mkdirSync(publicDir);
  writeFileSync(join(publicDir, 'index.html'), '<!doctype html><p>Made-up page</p>');
  const path = join(dir, 'demo');
  const commits = makeRepo(path);
  return { publicDir, repos: [{ name: 'demo', path }], commits };
}

function assertError(reply, status, code, message) {
  assert.equal(reply.status, status, message);
  assert.equal(reply.json?.error?.code, code, message);
  assert.equal(typeof reply.json.error.message, 'string', message);
}

const getRepos = (server, cookie) => send(server.port, { path: '/api/repos', headers: cookie ? { cookie } : {} });

/** Sends wrong passwords until the server refuses to check any more; returns that reply. */
async function exhaustAttempts(server) {
  for (let i = 0; i < 100; i++) {
    const reply = await server.login(`wrong ${i}`);
    if (reply.status === 429) return reply;
    assertError(reply, 401, 'bad_password');
  }
  return assert.fail('100 wrong passwords in a row were all checked');
}

test('the right password gives an empty 204 and a cookie that opens the API', async (t) => {
  const server = await startServer(t);
  const reply = await server.login(PASSWORD);
  assert.equal(reply.status, 204);
  assert.equal(reply.text, '');
  assert.equal(reply.headers['set-cookie'].length, 1);
  const opened = await getRepos(server, reply.headers['set-cookie'][0].split(';')[0]);
  assert.equal(opened.status, 200);
  assert.deepEqual(opened.json, { repos: [] });
});

test('a wrong password gives 401 and no cookie', async (t) => {
  const server = await startServer(t);
  const wrong = ['', 'wrong', PASSWORD.slice(0, -1), `${PASSWORD}x`, ` ${PASSWORD}`, PASSWORD.toUpperCase(), 'zażółć'];
  for (const password of wrong) {
    const reply = await server.login(password);
    assertError(reply, 401, 'bad_password', JSON.stringify(password));
    assert.equal(reply.headers['set-cookie'], undefined);
  }
});

test('a malformed login body gives 400', async (t) => {
  const server = await startServer(t);
  const bodies = ['', 'not json', '{"password":', '[]', 'null', '7', '"text"', '{}',
    '{"password":null}', '{"password":7}', `{"password":["${PASSWORD}"]}`, `password=${PASSWORD}`];
  for (const body of bodies) {
    const reply = await send(server.port, { method: 'POST', path: '/api/login', headers: { origin: server.origin }, body });
    assertError(reply, 400, 'bad_request', body);
    assert.equal(reply.headers['set-cookie'], undefined);
  }
});

test('an oversized login body gives 400 even with the right password in it', async (t) => {
  const server = await startServer(t);
  const body = LOGIN_BODY.padEnd(64 * 1024);
  for (const headers of [{ 'content-length': body.length }, { 'transfer-encoding': 'chunked' }]) {
    const reply = await send(server.port, {
      method: 'POST', path: '/api/login', headers: { origin: server.origin, ...headers }, body,
    });
    assertError(reply, 400, 'bad_request');
    assert.equal(reply.headers['set-cookie'], undefined);
  }
  assert.equal((await server.login(PASSWORD)).status, 204);
});

test('too many wrong passwords block every login until the window ends', async (t) => {
  let time = Date.now();
  const server = await startServer(t, { now: () => time });

  const blocked = await exhaustAttempts(server);
  assertError(blocked, 429, 'too_many_attempts');
  const seconds = Number(blocked.headers['retry-after']);
  assert.ok(seconds > 0, 'Retry-After says how long to wait');

  const right = await server.login(PASSWORD);
  assertError(right, 429, 'too_many_attempts', 'the right password is not checked either');
  assert.equal(right.headers['set-cookie'], undefined);
  assert.equal((await getRepos(server, server.cookie)).status, 200, 'open sessions go on');

  time += seconds * 1000 - 1000;
  assertError(await server.login(PASSWORD), 429, 'too_many_attempts');
  time += 1000;
  assertError(await server.login('wrong'), 401, 'bad_password');
  assert.equal((await server.login(PASSWORD)).status, 204);

  await exhaustAttempts(server); // the limit works again in a later window
});

test('wrong passwords sent all at once are limited too', async (t) => {
  const server = await startServer(t);
  const replies = await Promise.all(Array.from({ length: 60 }, (_, i) => server.login(`wrong ${i}`)));
  const statuses = replies.map((reply) => reply.status);
  assert.ok(statuses.every((status) => status === 401 || status === 429), statuses.join());
  assert.ok(statuses.includes(429), statuses.join());
  assertError(await server.login(PASSWORD), 429, 'too_many_attempts');
});

test('the cookie is HttpOnly, SameSite=Strict, for the whole site and for 30 days', async (t) => {
  const server = await startServer(t);
  const [pair, ...attributes] = (await server.login(PASSWORD)).headers['set-cookie'][0].split(';').map((part) => part.trim());
  assert.match(pair, /^[\w-]+=[\w.-]+$/);
  assert.deepEqual(
    attributes.map((attribute) => attribute.toLowerCase()).filter((attribute) => !attribute.startsWith('expires=')).sort(),
    ['httponly', `max-age=${30 * 24 * 60 * 60}`, 'path=/', 'samesite=strict'],
  );
});

test('the cookie does not contain the password in any encoding', async (t) => {
  const server = await startServer(t);
  const header = (await server.login(PASSWORD)).headers['set-cookie'][0].toLowerCase();
  for (const encoding of ['utf8', 'base64', 'base64url', 'hex']) {
    const encoded = Buffer.from(PASSWORD).toString(encoding).replace(/=+$/, '').toLowerCase();
    assert.ok(!header.includes(encoded), encoding);
  }
});

test('the cookie works after a restart and stops working after 30 days', async (t) => {
  const start = Date.now();
  let time = start;
  const now = () => time;
  const { cookie } = await startServer(t, { now });
  const restarted = await startServer(t, { now });

  assert.equal((await getRepos(restarted, cookie)).status, 200);
  time = start + 30 * DAY_MS - 5000;
  assert.equal((await getRepos(restarted, cookie)).status, 200);
  time = start + 30 * DAY_MS + 1000;
  assert.equal((await getRepos(restarted, cookie)).status, 401);
});

test('forged and altered cookies are rejected', async (t) => {
  const server = await startServer(t);
  const [name, value] = server.cookie.split('=');
  const [expires, signature] = value.split('.');
  const swapped = (text, i) => text.slice(0, i) + (text[i] === 'A' ? 'B' : 'A') + text.slice(i + 1);
  const later = String(Number(expires) + 1);

  assert.equal((await getRepos(server, `${name}=${expires}.${signature}`)).status, 200);
  const values = {
    empty: '',
    'made up': 'let-me-in',
    'password as value': PASSWORD,
    'expiry only': expires,
    'expiry with an empty signature': `${expires}.`,
    'signature only': `.${signature}`,
    'later expiry': `${later}.${signature}`,
    'endless expiry': `Infinity.${signature}`,
    'expiry written differently': `0${expires}.${signature}`,
    'changed start of signature': `${expires}.${swapped(signature, 0)}`,
    'changed middle of signature': `${expires}.${swapped(signature, 20)}`,
    'truncated signature': `${expires}.${signature.slice(0, -1)}`,
    'longer signature': `${expires}.${signature}A`,
    'extra part': `${expires}.${signature}.junk`,
    'extra assignment': `${expires}.${signature}=junk`,
    'signature in other case': `${expires}.${signature.toLowerCase()}`,
  };
  for (const [label, forged] of Object.entries(values)) {
    assert.equal((await getRepos(server, `${name}=${forged}`)).status, 401, label);
  }
  assert.equal((await getRepos(server, value)).status, 401, 'no name');
  assert.equal((await getRepos(server, `other=${value}`)).status, 401, 'other name');
  assert.equal((await getRepos(server, `x${server.cookie}`)).status, 401, 'longer name');
});

test('instances with different passwords have their own cookies, which do not mix', async (t) => {
  const one = await startServer(t);
  const two = await startServer(t, { password: OTHER_PASSWORD });
  const [nameOne] = one.cookie.split('=');
  const [nameTwo, valueTwo] = two.cookie.split('=');
  assert.notEqual(nameOne, nameTwo);

  assert.equal((await getRepos(one, two.cookie)).status, 401);
  assert.equal((await getRepos(one, `${nameOne}=${valueTwo}`)).status, 401, 'renamed');
  // A browser sends both to both ports.
  const both = `${one.cookie}; ${two.cookie}`;
  assert.equal((await getRepos(one, both)).status, 200);
  assert.equal((await getRepos(two, both)).status, 200);
});

test('the cookie is found among other cookies', async (t) => {
  const server = await startServer(t);
  for (const header of [
    `theme=dark; ${server.cookie}`,
    `${server.cookie}; theme=dark`,
    `a=1; b="x=y"; flag; ${server.cookie}; =; c=`,
    `theme=dark;${server.cookie}`,
  ]) {
    assert.equal((await getRepos(server, header)).status, 200, header);
  }
});

test('every API address except the login answers 401 without a cookie', async (t) => {
  const { repos, commits } = fixtures(t);
  const server = await startServer(t, { repos });
  const requests = [
    ['GET', '/api'],
    ['GET', '/api/'],
    ['GET', '/api/login'],
    ['GET', '/api/repos'],
    ['GET', '/api/repos?x=1'],
    ['HEAD', '/api/repos'],
    ['GET', '/api/repos/demo/versions'],
    ['GET', '/api/repos/demo/sizes'],
    ['GET', `/api/repos/demo/files/${commits.last}`],
    ['GET', `/api/repos/demo/files/${UNKNOWN_SHA}`],
    ['GET', '/api/repos/demo/files/not-a-sha'],
    ['GET', `/api/repos/demo/compare/${commits.first}/${commits.last}`],
    ['POST', '/api/repos/demo/refresh'],
    ['GET', '/api/repos/unknown/versions'],
    ['POST', '/api/repos/unknown/refresh'],
    ['GET', '/api/unknown'],
    ['POST', '/api/unknown'],
    ['PUT', '/api/login'],
    ['DELETE', '/api/repos/demo'],
    ['OPTIONS', '/api/repos'],
  ];
  const messages = new Set();
  for (const [method, path] of requests) {
    const reply = await send(server.port, { method, path, headers: { origin: server.origin } });
    assert.equal(reply.status, 401, `${method} ${path}`);
    if (method !== 'HEAD') messages.add(reply.text);
  }
  assert.equal(messages.size, 1, 'the answer does not tell what exists');
  assert.equal(JSON.parse([...messages][0]).error.code, 'unauthorized');
});

test('local Host names are accepted with any port, for files and for the API', async (t) => {
  const { publicDir } = fixtures(t);
  const { port, cookie } = await startServer(t, { publicDir });
  for (const name of ['localhost', '127.0.0.1', '[::1]']) {
    for (const host of [name, `${name}:${port}`, `${name}:80`, `${name}:65535`]) {
      assert.equal((await send(port, { path: '/', headers: { host } })).status, 200, host);
      assert.equal((await send(port, { path: '/api/repos', headers: { host, cookie } })).status, 200, host);
    }
  }
});

test('any other Host gets 403, for files and for the API', async (t) => {
  const { publicDir } = fixtures(t);
  const { port, cookie } = await startServer(t, { publicDir });
  const hosts = ['', 'evil.example', `evil.example:${port}`, 'localhost.evil.example', '127.0.0.1.evil.example',
    '127.0.0.1@evil', `127.0.0.1:${port}@evil.example`, 'evil.example#localhost', 'evil-localhost', '[::1].evil.example',
    '[::1', '::1', '0.0.0.0', '127.0.0.2', '2130706433', 'localhost:port',
    `localhost:${port}:${port}`, 'localhost, evil.example'];
  for (const host of hosts) {
    // As a list, because Node's client replaces an empty Host given in an object.
    const headers = Object.entries({ host, cookie, origin: `http://${host}` });
    for (const path of ['/', '/missing.js', '/api/repos', '/api/unknown']) {
      assertError(await send(port, { path, headers }), 403, 'forbidden', `${JSON.stringify(host)} ${path}`);
    }
    const login = await send(port, { method: 'POST', path: '/api/login', headers, body: LOGIN_BODY });
    assertError(login, 403, 'forbidden', `${JSON.stringify(host)} login`);
    assert.equal(login.headers['set-cookie'], undefined);
  }
});

test('a POST needs an Origin equal to the address it was sent to', async (t) => {
  const { repos } = fixtures(t);
  const { port, origin, cookie } = await startServer(t, { repos });
  const post = (path, headers) => send(port, {
    method: 'POST', path, headers: { cookie, ...headers }, body: LOGIN_BODY,
  });
  const refused = [
    undefined, '', 'null', 'http://127.0.0.1', `http://127.0.0.1:${port - 1}`, `http://localhost:${port}`,
    'http://evil.example', `http://evil.example:${port}`, `http://127.0.0.1.evil.example:${port}`,
    `https://127.0.0.1:${port}`, `127.0.0.1:${port}`, `${origin}.evil.example`, `${origin} http://evil.example`,
  ];
  for (const path of ['/api/login', '/api/repos/demo/refresh']) {
    for (const value of refused) {
      const reply = await post(path, value === undefined ? {} : { origin: value });
      assertError(reply, 403, 'forbidden', `${path} ${value}`);
      assert.equal(reply.headers['set-cookie'], undefined);
    }
  }
  assert.equal((await post('/api/login', { origin })).status, 204);
  assert.equal((await post('/api/repos/demo/refresh', { origin })).status, 200);
});

test('a POST through a tunnel with another port is accepted', async (t) => {
  const { repos } = fixtures(t);
  const { port, cookie } = await startServer(t, { repos });
  for (const host of ['localhost:15777', '127.0.0.1:15777', '[::1]:15777']) {
    const headers = { host, origin: `http://${host}`, cookie };
    const login = (more) => send(port, {
      method: 'POST', path: '/api/login', headers: { ...headers, ...more }, body: LOGIN_BODY,
    });
    assert.equal((await login()).status, 204, host);
    assertError(await login({ origin: `http://127.0.0.1:${port}` }), 403, 'forbidden', host);
    assert.equal((await send(port, { method: 'POST', path: '/api/repos/demo/refresh', headers })).status, 200, host);
  }
});

test('the API refuses requests that a browser marks as coming from another site', async (t) => {
  const { publicDir } = fixtures(t);
  const { port, origin, cookie } = await startServer(t, { publicDir });
  const api = (site) => send(port, { path: '/api/repos', headers: { cookie, 'sec-fetch-site': site } });
  const login = (site) => send(port, {
    method: 'POST', path: '/api/login', headers: { origin, 'sec-fetch-site': site }, body: LOGIN_BODY,
  });
  for (const site of ['cross-site', 'same-site', 'made-up']) {
    assertError(await api(site), 403, 'forbidden', site);
    assertError(await login(site), 403, 'forbidden', site);
  }
  for (const site of ['same-origin', 'none']) {
    assert.equal((await api(site)).status, 200, site);
    assert.equal((await login(site)).status, 204, site);
  }
  for (const site of ['cross-site', 'same-site', 'same-origin', 'none']) {
    assert.equal((await send(port, { path: '/', headers: { 'sec-fetch-site': site } })).status, 200, `static, ${site}`);
  }
});

test('every kind of response has the security headers, and API responses are not stored', async (t) => {
  const { publicDir, repos } = fixtures(t);
  const server = await startServer(t, { publicDir, repos });
  const { port, cookie, origin } = server;
  const evil = { host: 'evil.example', cookie };
  const replies = [
    [200, 'page', await send(port, { path: '/' })],
    [404, 'missing page', await send(port, { path: '/missing.js' })],
    [403, 'page for another Host', await send(port, { path: '/', headers: evil })],
    [200, '/api repos', await server.get('/api/repos')],
    [200, '/api versions', await server.get('/api/repos/demo/versions')],
    [200, '/api sizes', await server.get('/api/repos/demo/sizes')],
    [204, '/api login', await server.login(PASSWORD)],
    [400, '/api malformed login', await send(port, { method: 'POST', path: '/api/login', headers: { origin }, body: '{' })],
    [401, '/api wrong password', await server.login('wrong')],
    [401, '/api without a cookie', await send(port, { path: '/api/repos' })],
    [403, '/api for another Host', await send(port, { path: '/api/repos', headers: evil })],
    [404, '/api unknown version', await server.get(`/api/repos/demo/files/${UNKNOWN_SHA}`)],
    [404, '/api unknown repository', await server.get('/api/repos/unknown/versions')],
    [429, '/api blocked login', await exhaustAttempts(server)],
  ];
  for (const [status, label, { status: actual, headers }] of replies) {
    assert.equal(actual, status, label);
    assert.equal(headers['content-security-policy'], CSP, label);
    assert.equal(headers['x-content-type-options'], 'nosniff', label);
    assert.equal(headers['referrer-policy'], 'no-referrer', label);
    assert.equal(headers['access-control-allow-origin'], undefined, label);
    if (label.startsWith('/api')) assert.equal(headers['cache-control'], 'no-store', label);
  }
});
