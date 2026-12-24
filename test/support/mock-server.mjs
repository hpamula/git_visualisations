// A stand-in for the real server: the same HTTP contract and headers, with made-up repositories.
// Run directly to look at the interface: node test/support/mock-server.mjs [port]
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname } from 'node:path';
import { pathToFileURL } from 'node:url';

const PUBLIC = new URL('../../public/', import.meta.url);

const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
  "connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
};

// ---- A tiny imitation of git: every commit holds its parents and what it changed in the first of them,
// { path: size | null }; a null size deletes the file. The contents of a file are other ones after every
// change, unless `contents` names them, { path: name }: files with the same name are the same everywhere,
// also in another repository.

const hash = (text) => createHash('sha1').update(text).digest('hex');

export class FakeRepo {
  constructor(id) {
    this.id = id;
    this.name = id;
    this.commits = []; // from the oldest
    this.pending = []; // appear after a refresh
    this.head = null;
    this.refreshedAt = null;
    this.time = Date.UTC(2024, 0, 8, 9, 0) / 1000;
  }

  make(subject, changes, {
    parent = this.head, merged = null, tags = [], branch = null, author = 'Ada Example', unknown = [], contents = {},
  } = {}) {
    const sha = hash(`${this.id} ${this.commits.length + this.pending.length} ${subject}`);
    this.time += 4567;
    return { sha, parent, merged, subject, changes, tags, branch, author, unknown, contents, time: this.time };
  }

  commit(...args) {
    const commit = this.make(...args);
    this.commits.push(commit);
    if (commit.branch === null) this.head = commit.sha;
    return commit.sha;
  }

  commitUpstream(subject, changes, options) {
    const { sha: parent } = this.pending.findLast(({ branch }) => branch === null) ?? { sha: this.head };
    const commit = this.make(subject, changes, { parent, ...options });
    this.pending.push(commit);
    return commit.sha;
  }

  refresh() {
    const changed = this.pending.length > 0;
    for (const commit of this.pending.splice(0)) {
      this.commits.push(commit);
      if (commit.branch === null) this.head = commit.sha;
    }
    this.refreshedAt = new Date().toISOString();
    return { changed, refreshedAt: this.refreshedAt };
  }

  find(sha) {
    return this.commits.find((commit) => commit.sha === sha);
  }

  versions() {
    const versions = this.commits.toReversed().map(({ sha, time, author, subject, tags, branch }) => ({
      sha, time, author, subject, tags, branches: sha === this.head ? ['main'] : branch ? [branch] : [], branch,
    }));
    return { defaultSha: this.head, defaultBranch: this.head && 'main', refreshedAt: this.refreshedAt, versions };
  }

  // What a commit does to a file: { id, size }, null when it deletes the file.
  static #fileAfter({ sha, changes, unknown, contents }, path) {
    const size = changes[path];
    if (size === null) return null;
    const id = hash(size === 0 ? 'empty' : `contents ${contents[path] ?? `of ${path} in ${sha}`}`);
    return { id, size: unknown.includes(path) ? null : size };
  }

  tree(sha) {
    const bySha = new Map(this.commits.map((commit) => [commit.sha, commit]));
    const line = [];
    for (let commit = bySha.get(sha); commit; commit = bySha.get(commit.parent)) line.push(commit);
    const tree = new Map();
    for (const commit of line.reverse()) {
      for (const path of Object.keys(commit.changes)) {
        const file = FakeRepo.#fileAfter(commit, path);
        if (file) tree.set(path, file);
        else tree.delete(path);
      }
    }
    return tree;
  }

  // For every commit from the oldest [{ path, before, after }], each file { id, size } or null, as compared with
  // the first parent. In one go, as there are thousands of commits.
  differences() {
    const lastChild = new Map(this.commits.map(({ sha, parent }) => [parent, sha]));
    const trees = new Map();
    return this.commits.map((commit) => {
      // The last child may go on with the tree of its parent, the others need their own.
      const before = trees.get(commit.parent) ?? new Map();
      const tree = lastChild.get(commit.parent) === commit.sha ? before : new Map(before);
      trees.set(commit.sha, tree);
      return Object.keys(commit.changes).map((path) => {
        const difference = { path, before: tree.get(path) ?? null, after: FakeRepo.#fileAfter(commit, path) };
        if (difference.after) tree.set(path, difference.after);
        else tree.delete(path);
        return difference;
      });
    });
  }

  // Of every version, null when the size of some file is unknown.
  sizes() {
    const totals = new Map(); // sha -> { bytes, unknown }
    const differences = this.differences();
    const sizes = this.commits.map(({ sha, parent }, index) => {
      const total = { ...totals.get(parent) ?? { bytes: 0, unknown: 0 } };
      for (const { before, after } of differences[index]) {
        for (const [file, sign] of [[before, -1], [after, 1]]) {
          if (file?.size === null) total.unknown += sign;
          else if (file) total.bytes += sign * file.size;
        }
      }
      totals.set(sha, total);
      return { sha, size: total.unknown ? null : total.bytes };
    });
    return { sizes };
  }

  // Which files every commit added, changed and removed, as indexes into `paths`; the newest commit first.
  history() {
    const indexes = new Map();
    const indexOf = (path) => {
      if (!indexes.has(path)) indexes.set(path, indexes.size);
      return indexes.get(path);
    };
    const differences = this.differences();
    const commits = this.commits.map(({ sha, parent, merged }, index) => {
      const commit = { sha, parents: [parent, merged].filter(Boolean), added: [], changed: [], removed: [] };
      for (const { path, before, after } of differences[index]) {
        if (before && after && before.id !== after.id) commit.changed.push(indexOf(path));
        if (!before && after) commit.added.push(indexOf(path));
        if (before && !after) commit.removed.push(indexOf(path));
      }
      return commit;
    });
    return { paths: [...indexes.keys()], commits: commits.reverse() };
  }

  files(sha) {
    const tree = this.tree(sha);
    const files = [...tree.keys()].sort(comparePaths).map((path) => ({ path, ...tree.get(path) }));
    return { sha, files };
  }
}

const collator = new Intl.Collator('en');

// In every directory its files first, then its subdirectories, alphabetically.
export function comparePaths(a, b) {
  const [x, y] = [a.split('/'), b.split('/')];
  for (let i = 0; ; i += 1) {
    const [xIsFile, yIsFile] = [i === x.length - 1, i === y.length - 1];
    if (xIsFile !== yIsFile) return xIsFile ? -1 : 1;
    if (x[i] !== y[i]) return collator.compare(x[i], y[i]) || (x[i] < y[i] ? -1 : 1);
    if (xIsFile) return 0;
  }
}

export function createRandom(seed) { // mulberry32: the same data on every run
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

const WORDS = ['amber', 'basin', 'cedar', 'delta', 'ember', 'fjord', 'grove', 'harbor', 'inlet', 'juniper',
  'kelp', 'lagoon', 'meadow', 'nectar', 'orchid', 'pebble', 'quartz', 'ridge', 'spruce', 'tundra'];
const EXTENSIONS = ['.mjs', '.css', '.html', '.json', '.md', '.test.mjs', '.svg'];

function bigRepo() {
  const repo = new FakeRepo('landscape');
  const random = createRandom(7);
  const choose = (list) => list[Math.floor(random() * list.length)];
  const size = () => { // log-normal, median about 4 KB
    const normal = Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
    return Math.min(Math.round(4096 * Math.exp(1.4 * normal)), 900_000);
  };

  const directories = [''];
  while (directories.length < 260) {
    const parent = choose(directories);
    const directory = `${parent}${choose(WORDS)}/`;
    if (parent.split('/').length <= 9 && !directories.includes(directory)) directories.push(directory);
  }
  const paths = new Set(['README.md', 'package.json', 'media/intro.mp4']);
  while (paths.size < 3000) paths.add(`${choose(directories)}${choose(WORDS)}-${choose(WORDS)}${choose(EXTENSIONS)}`);

  const first = Object.fromEntries([...paths].map((path) => [path, size()]));
  first['media/intro.mp4'] = 20 * 1024 * 1024;
  repo.commit('Plant the first seeds', first, { tags: ['v0.1.0'] });
  const list = [...paths].filter((path) => path !== 'media/intro.mp4');

  for (let i = 1; i < 2000; i += 1) {
    const changes = {};
    for (let n = Math.ceil(random() * 6); n > 0; n -= 1) changes[choose(list)] = size();
    if (i % 40 === 0) changes[choose(list)] = null;
    if (i % 25 === 0) changes[`${choose(directories)}new-${i}.mjs`] = size();
    const branch = i > 1900 && i % 9 === 0 ? 'try/other-colours-of-the-sky' : null;
    repo.commit(`${choose(['Add', 'Fix', 'Move', 'Trim', 'Rewrite'])} the ${choose(WORDS)} ${choose(WORDS)}` +
      (i % 7 === 0 ? ' so that it keeps working when the river rises above the old bridge' : ''), changes,
    { branch, tags: i % 100 === 0 ? [`v0.${i / 100}.0`] : [], author: choose(['Ada Example', 'Jan Przykład']) });
  }
  return repo;
}

export const HOSTILE = {
  html: '<img src=x onerror="document.title=1">.html',
  newline: 'docs/line\nbreak\u0007.txt',
  long: `docs/${'very-long-name-'.repeat(24)}end.txt`,
  spaces: 'docs/spaces at the end  ',
  reversed: 'docs/\u202Etxt.exe',
};

function smallRepo() {
  const repo = new FakeRepo('garden');
  repo.commit('Start', {
    'README.md': 1000, 'old.txt': 3000, 'grows.txt': 1024, 'shrinks.txt': 8192, 'rewritten.txt': 2048,
    'empty.txt': 0, 'src/index.mjs': 4096, 'src/a/b/c/deep.mjs': 512, 'zebra/last.txt': 16384,
  }, { tags: ['v1.0.0'] });
  repo.commit('Zmień kilka plików: zażółć gęślą jaźń', {
    'old.txt': null, 'grows.txt': 4096, 'shrinks.txt': 1024, 'rewritten.txt': 2048, 'src/new.mjs': 6000,
  });
  repo.commit('Try something on the side', { 'side.txt': 700 }, { branch: 'side' });
  repo.commit('<b>Hostile</b> names\u202E and a subject that is much too long to fit into a single line of the panel', {
    [HOSTILE.html]: 5000, [HOSTILE.newline]: 300, [HOSTILE.long]: 12000, [HOSTILE.spaces]: 80, [HOSTILE.reversed]: 90,
    'not-downloaded.bin': 1,
  }, { tags: ['v2.0.0', 'v2.0.0-<i>rc</i>'], unknown: ['not-downloaded.bin'], author: '<u>Mallory</u>' });
  return repo;
}

// ---- HTTP

// The returned `mock` can be steered while running:
//   extensions             the most popular ones, from the first
//   rankings               ids joined with commas -> other ones for these repositories together
//   failRefresh            true: refreshing answers 502
//   delay(part, ms)        slows down requests whose address contains `part`
//   fail(part, status, code)   answers them with an error; without a status: normally again
//   logOut()               forgets every session
//   requests               ["GET /api/repos", ...]
//   repos                  id -> FakeRepo
export async function startMock({ port = 0, password = randomBytes(24).toString('base64url') } = {}) {
  const repos = new Map([bigRepo(), smallRepo(), new FakeRepo('meadow')].map((repo) => [repo.id, repo]));
  const sessions = new Set();
  const delays = new Map();
  const failures = new Map();
  let attempts = 0;

  const fail = (status, code) => ({ status, body: { error: { code, message: code } } });

  async function answer(request, url) {
    const { method } = request;
    if (method === 'POST' && request.headers.origin !== `http://${request.headers.host}`) return fail(403, 'forbidden');

    if (url.pathname === '/api/login' && method === 'POST') {
      let text = '';
      for await (const chunk of request) text += chunk;
      if (attempts >= 5) return fail(429, 'too_many_attempts');
      if (JSON.parse(text).password !== password) {
        attempts += 1;
        return fail(401, 'bad_password');
      }
      attempts = 0;
      const session = randomBytes(16).toString('hex');
      sessions.add(session);
      return { status: 204, cookie: `mock=${session}; HttpOnly; SameSite=Strict; Path=/` };
    }

    if (!sessions.has(/mock=(\w+)/.exec(request.headers.cookie ?? '')?.[1])) return fail(401, 'unauthorized');
    for (const [part, failure] of failures) if (url.pathname.includes(part)) return failure;

    if (url.pathname === '/api/repos') return { body: { repos: [...repos.values()].map(({ id, name }) => ({ id, name })) } };
    if (url.pathname === '/api/extensions') {
      const own = mock.rankings.get(url.searchParams.getAll('repo').join());
      return { body: { extensions: own ?? mock.extensions } };
    }
    const [, , , id, action, ...shas] = url.pathname.split('/').map(decodeURIComponent);
    const repo = repos.get(id);
    if (!repo || !shas.every((sha) => repo.find(sha))) return fail(404, 'not_found');
    if (method === 'POST' && action === 'refresh') return mock.failRefresh ? fail(502, 'fetch_failed') : { body: repo.refresh() };
    if (action === 'versions') return { body: repo.versions() };
    if (action === 'sizes' && !shas.length) return { body: repo.sizes() };
    if (action === 'history' && !shas.length) return { body: repo.history() };
    if (action === 'files' && shas.length === 1) return { body: repo.files(...shas) };
    return fail(404, 'not_found');
  }

  async function serveFile(url, response) {
    const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const type = TYPES[extname(name)];
    const content = type && !name.includes('/') && await readFile(new URL(name, PUBLIC)).catch(() => null);
    if (!content) return response.writeHead(404).end();
    return response.writeHead(200, { 'content-type': type }).end(content);
  }

  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    response.setHeader('content-security-policy', CSP);
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('referrer-policy', 'no-referrer');
    if (!url.pathname.startsWith('/api/')) return serveFile(url, response);

    mock.requests.push(`${request.method} ${url.pathname}`);
    const { status = 200, body, cookie } = await answer(request, url);
    for (const [part, ms] of delays) {
      if (url.pathname.includes(part)) await new Promise((resolve) => { setTimeout(resolve, ms); });
    }
    if (cookie) response.setHeader('set-cookie', cookie);
    response.writeHead(status, { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8' });
    return response.end(body && JSON.stringify(body));
  });

  const mock = {
    password,
    repos,
    requests: [],
    extensions: ['txt', 'mjs', 'css', 'html', 'json'],
    rankings: new Map(),
    failRefresh: false,
    delay: (part, ms) => (ms ? delays.set(part, ms) : delays.delete(part)),
    fail: (part, status, code) => (status ? failures.set(part, fail(status, code)) : failures.delete(part)),
    logOut: () => sessions.clear(),
    close: () => new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    }),
  };
  await new Promise((resolve) => { server.listen(port, '127.0.0.1', resolve); });
  mock.url = `http://127.0.0.1:${server.address().port}`;
  return mock;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mock = await startMock({ port: Number(process.argv[2] ?? 0) });
  console.log(`${mock.url}\npassword: ${mock.password}`);
}
