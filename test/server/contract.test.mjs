// The data part of the HTTP contract: repos, versions, files and compare.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, readlinkSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { addCommit, BIG_FILE_SIZE, gitIn, makeRepo, ODD_FILES, SUBMODULE } from '../support/make-repo.mjs';
import { clone, startServer, tempDir } from './helpers.mjs';

const SHA = /^[0-9a-f]{40}$/;
const IDENTITY = ['-c', 'user.name=Ada Example', '-c', 'user.email=someone@example.com'];

/** Serves the repository at `path` as "demo"; the readers insist on a 200. */
async function serve(t, path) {
  const server = await startServer(t, { repos: [{ name: 'demo', path }] });
  const read = async (route) => {
    const { status, json, text } = await server.get(`/api/repos/demo/${route}`);
    assert.equal(status, 200, `${route}: ${text}`);
    return json;
  };
  return {
    ...server,
    versions: () => read('versions'),
    files: (sha) => read(`files/${sha}`),
    compare: (from, to) => read(`compare/${from}/${to}`),
  };
}

/** The repository with every odd case, changed by `prepare` before it is served. */
async function serveOdd(t, prepare = () => {}) {
  const dir = join(tempDir(t), 'odd');
  const commits = makeRepo(dir);
  const extra = prepare(dir, commits);
  return { dir, commits, extra, ...(await serve(t, dir)) };
}

function emptyRepo(t) {
  const dir = tempDir(t);
  gitIn(dir, ['init', '--quiet', '--initial-branch=main']);
  return dir;
}

const lines = (text) => text.split('\n').filter(Boolean);
const find = (body, sha) => body.versions.find((version) => version.sha === sha);
const tag = (dir, name, target) => gitIn(dir, [...IDENTITY, 'tag', '-a', '-m', name, name, target]);
const commitTree = (dir, tree, parent) => gitIn(dir, [...IDENTITY, 'commit-tree', '-m', 'Loose commit', '-p', parent, tree]);

/** Checks everything the contract says about any answer to /versions, asking git itself. */
function assertVersions(dir, body) {
  assert.deepEqual(Object.keys(body).sort(), ['defaultBranch', 'defaultSha', 'refreshedAt', 'versions']);
  const position = new Map(body.versions.map(({ sha }, i) => [sha, i]));
  assert.equal(position.size, body.versions.length, 'every version once');
  assert.match(body.defaultSha, SHA);
  assert.ok(position.has(body.defaultSha), 'the default version is listed');
  for (const version of body.versions) {
    assert.deepEqual(Object.keys(version).sort(), ['author', 'branch', 'branches', 'sha', 'subject', 'tags', 'time']);
    assert.match(version.sha, SHA);
    assert.ok(Number.isSafeInteger(version.time));
    assert.equal(typeof version.author, 'string');
    assert.equal(typeof version.subject, 'string');
    for (const names of [version.tags, version.branches]) {
      assert.ok(Array.isArray(names) && names.every((name) => typeof name === 'string'));
    }
    assert.ok(version.branch === null || typeof version.branch === 'string');
  }

  const revisions = (...args) => lines(gitIn(dir, ['rev-list', ...args]));
  assert.deepEqual([...position.keys()].sort(), revisions('--branches', '--remotes', '--tags', body.defaultSha).sort());
  for (const line of revisions('--parents', '--branches', '--remotes', '--tags', body.defaultSha)) {
    const [sha, ...parents] = line.split(' ');
    for (const parent of parents) assert.ok(position.get(sha) < position.get(parent), `${sha} comes before ${parent}`);
  }

  const onDefault = new Set(revisions(body.defaultSha));
  const onBranches = new Set(revisions('--branches', '--remotes'));
  for (const { sha, branch } of body.versions) {
    assert.equal(branch !== null, onBranches.has(sha) && !onDefault.has(sha), `branch of ${sha}: ${branch}`);
  }
  const names = body.versions.flatMap(({ branches }) => branches);
  assert.equal(new Set(names).size, names.length, `a branch has one tip: ${names}`);
}

/** The documented order, written the obvious way: files, then each subdirectory. */
function inOrder(paths) {
  const alphabetically = (a, b) => a.localeCompare(b, 'en');
  const files = paths.filter((path) => !path.includes('/')).sort(alphabetically);
  const inside = Map.groupBy(paths.filter((path) => path.includes('/')), (path) => path.slice(0, path.indexOf('/') + 1));
  return [
    ...files,
    ...[...inside.keys()].sort((a, b) => alphabetically(a.slice(0, -1), b.slice(0, -1))).flatMap((directory) => (
      inOrder(inside.get(directory).map((path) => path.slice(directory.length))).map((path) => directory + path)
    )),
  ];
}

const pathsOf = ({ files }) => files.map(({ path }) => path);
/** Comparable regardless of order; two files may be shown under the same name. */
const sorted = (files) => files.map((file) => JSON.stringify(file)).sort();

const ODD_LISTED = ODD_FILES.map(([path, content, mode]) => (
  { path: Buffer.from(path).toString('utf8'), size: mode === SUBMODULE ? 0 : Buffer.byteLength(content) }
));

/** What differs between the first two versions; everything else is the same. */
const FIRST_TO_SECOND = [
  { path: 'README.md', status: 'changed', fromSize: 10, toSize: 23 },
  { path: 'run.sh', status: 'changed', fromSize: 10, toSize: 10 }, // only its mode
  { path: 'level1/depth1.txt', status: 'changed', fromSize: 2, toSize: 2 },
  { path: 'level1/level2/depth2.txt', status: 'removed', fromSize: 4, toSize: null },
  { path: 'src/app.mjs', status: 'added', fromSize: null, toSize: 22 },
  { path: 'src/Zebra.mjs', status: 'added', fromSize: null, toSize: 2 },
  { path: 'src/apple/seed.mjs', status: 'added', fromSize: null, toSize: 5 },
];

/** Content of every file below `dir`, to show that nothing was written. */
function snapshot(dir) {
  return Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true })
    .map((entry) => [join(entry.parentPath, entry.name), entry])
    .map(([path, entry]) => {
      if (entry.isSymbolicLink()) return [path, readlinkSync(path)];
      return [path, entry.isFile() ? createHash('sha256').update(readFileSync(path)).digest('hex') : 'directory'];
    }));
}

// --- repos

test('repos are listed in configuration order, each with a unique id that works in a URL', async (t) => {
  const dir = emptyRepo(t);
  const names = ['zebra', 'demo', 'Ważny projekt / 1', 'demo'];
  const server = await startServer(t, { repos: names.map((name) => ({ name, path: dir })) });
  const { status, headers, json } = await server.get('/api/repos');
  assert.equal(status, 200);
  assert.match(headers['content-type'], /^application\/json; charset=utf-8$/i);
  assert.deepEqual(Object.keys(json), ['repos']);
  assert.deepEqual(json.repos.map(({ name }) => name), names);
  assert.equal(json.repos[1].id, 'demo');
  assert.equal(new Set(json.repos.map(({ id }) => id)).size, names.length);
  for (const repo of json.repos) {
    assert.deepEqual(Object.keys(repo).sort(), ['id', 'name']);
    assert.equal((await server.get(`/api/repos/${repo.id}/versions`)).status, 200);
  }
});

// --- versions

test('versions come newest first with exactly the documented fields', async (t) => {
  const { dir, commits, ...api } = await serveOdd(t);
  const body = await api.versions();
  assertVersions(dir, body);
  assert.equal(body.defaultSha, commits.last);
  assert.equal(body.defaultBranch, 'main');
  assert.equal(body.refreshedAt, null);
  assert.deepEqual(
    body.versions.map(({ sha }) => sha),
    ['last', 'merge', 'open2', 'option', 'feature2', 'open1', 'third', 'feature1', 'second', 'first'].map((name) => commits[name]),
  );
  assert.deepEqual(find(body, commits.second), {
    sha: commits.second,
    time: 1_700_000_120,
    author: 'Zoë Przykładowa',
    subject: 'Change, add and remove files',
    tags: ['v1'],
    branches: [],
    branch: null,
  });
  assert.deepEqual(find(body, commits.open2), {
    sha: commits.open2,
    time: 1_700_000_480,
    author: 'Ada Example',
    subject: 'More unmerged work',
    tags: [],
    branches: ['open/work'],
    branch: 'open/work',
  });
  assert.equal(find(body, commits.third).subject, '<b>Markup</b> & "quotes"');
});

test('branch is null on the default branch, also for merged commits, and names a branch elsewhere', async (t) => {
  const { commits, ...api } = await serveOdd(t);
  const body = await api.versions();
  for (const name of ['first', 'second', 'third', 'feature1', 'feature2', 'merge', 'last']) {
    assert.equal(find(body, commits[name]).branch, null, name);
  }
  assert.equal(find(body, commits.open2).branch, 'open/work');
  assert.equal(find(body, commits.option).branch, '--upload-pack=pwned');
  assert.ok(['open/work', '--upload-pack=pwned'].includes(find(body, commits.open1).branch));
});

test('branches are shown at their tips only', async (t) => {
  const { commits, ...api } = await serveOdd(t, (dir, { last }) => gitIn(dir, ['branch', 'same-place', last]));
  const tips = (await api.versions()).versions.filter(({ branches }) => branches.length);
  assert.deepEqual(Object.fromEntries(tips.map(({ sha, branches }) => [sha, branches.sort()])), {
    [commits.last]: ['main', 'same-place'],
    [commits.open2]: ['open/work'],
    [commits.option]: ['--upload-pack=pwned'],
  });
});

test('a child comes before its parents even when commit dates say otherwise', async (t) => {
  const { dir, extra, ...api } = await serveOdd(t, (repo) => {
    const future = addCommit(repo, { time: 2_000_000_000, files: [['a.txt', 'a']] });
    const past = addCommit(repo, { time: 1000, files: [['a.txt', 'b']] });
    const work = addCommit(repo, { ref: 'refs/heads/open/work', time: 500, files: [['a.txt', 'c']] });
    const tree = gitIn(repo, ['rev-parse', `${past}^{tree}`]);
    const merge = gitIn(repo, [...IDENTITY, 'commit-tree', '-m', 'Merge', '-p', work, '-p', past, tree]);
    gitIn(repo, ['update-ref', 'refs/heads/main', merge]);
    const last = addCommit(repo, { time: 1, files: [['a.txt', 'd']] });
    return { future, past, last };
  });
  const body = await api.versions();
  assertVersions(dir, body);
  assert.equal(find(body, extra.last).time, 1);
  assert.equal(find(body, extra.future).time, 2_000_000_000);
});

test('an empty commit message gives an empty subject and does not shift the fields', async (t) => {
  const { dir, commits, extra, ...api } = await serveOdd(t, (repo) => addCommit(repo, { subject: '' }));
  const body = await api.versions();
  assertVersions(dir, body);
  assert.equal(find(body, extra).subject, '');
  assert.equal(find(body, extra).author, 'Ada Example');
  assert.equal(find(body, commits.last).subject, 'Last change');
});

test('annotated, lightweight and nested tags are shown at their commit', async (t) => {
  const { commits, ...api } = await serveOdd(t, (dir, { second, last }) => {
    tag(dir, 'nested', 'v1');
    tag(dir, 'nested-twice', 'nested');
    gitIn(dir, ['tag', 'light', second]);
    gitIn(dir, ['tag', 'zażółć', last]);
    gitIn(dir, ['branch', 'v1', last]); // a branch may share the name of a tag
  });
  const tagged = (await api.versions()).versions.filter(({ tags }) => tags.length);
  assert.deepEqual(Object.fromEntries(tagged.map(({ sha, tags }) => [sha, tags.sort()])), {
    [commits.second]: ['light', 'nested', 'nested-twice', 'v1'],
    [commits.last]: ['v2', 'zażółć'],
  });
});

test('tags of a blob or a tree are ignored', async (t) => {
  const { dir, commits, ...api } = await serveOdd(t, (repo) => {
    gitIn(repo, ['tag', 'a-blob', 'main:README.md']);
    gitIn(repo, ['tag', 'a-tree', 'main^{tree}']);
    tag(repo, 'annotated-blob', 'main:README.md');
    tag(repo, 'nested-tree', gitIn(repo, ['mktag'], [
      `object ${gitIn(repo, ['rev-parse', 'main^{tree}'])}`, 'type tree', 'tag inner',
      'tagger Ada Example <someone@example.com> 1700000000 +0000', '', 'inner', '',
    ].join('\n')));
  });
  const body = await api.versions();
  assertVersions(dir, body);
  assert.deepEqual(body.versions.flatMap(({ tags }) => tags).sort(), ['v1', 'v2']);
  assert.equal(body.defaultSha, commits.last);
});

test('a commit that only a tag leads to is a version without a branch', async (t) => {
  const { dir, extra, ...api } = await serveOdd(t, (repo, { last }) => {
    const sha = commitTree(repo, `${last}^{tree}`, last);
    gitIn(repo, ['tag', 'only-tag', sha]);
    return sha;
  });
  const body = await api.versions();
  assertVersions(dir, body);
  assert.deepEqual(find(body, extra).tags, ['only-tag']);
  assert.equal(body.defaultBranch, 'main');
  assert.equal((await api.files(extra)).sha, extra);
});

test('without a remote the default branch is the one HEAD is on', async (t) => {
  const { dir, commits, ...api } = await serveOdd(t, (repo) => gitIn(repo, ['symbolic-ref', 'HEAD', 'refs/heads/open/work']));
  const body = await api.versions();
  assertVersions(dir, body);
  assert.equal(body.defaultBranch, 'open/work');
  assert.equal(body.defaultSha, commits.open2);
  assert.equal(find(body, commits.open1).branch, null);
  assert.equal(find(body, commits.last).branch, 'main');
});

test('a detached HEAD is the default version, even when no branch leads to it', async (t) => {
  const { dir, commits, extra, ...api } = await serveOdd(t, (repo, { third }) => {
    const sha = commitTree(repo, `${third}^{tree}`, third);
    gitIn(repo, ['update-ref', '--no-deref', 'HEAD', sha]);
    return sha;
  });
  const body = await api.versions();
  assertVersions(dir, body);
  assert.equal(body.defaultSha, extra);
  assert.equal(body.defaultBranch, null);
  assert.equal(find(body, commits.third).branch, null);
  assert.equal(find(body, commits.last).branch, 'main');
  assert.equal((await api.files(extra)).sha, extra);
});

test('HEAD on a branch that does not exist still gives a listed default version', async (t) => {
  const { dir, ...api } = await serveOdd(t, (repo) => gitIn(repo, ['symbolic-ref', 'HEAD', 'refs/heads/nowhere']));
  const body = await api.versions();
  assertVersions(dir, body);
  assert.notEqual(body.defaultBranch, 'nowhere');
});

test('a clone shows the same versions as its source', async (t) => {
  const { dir, commits, ...source } = await serveOdd(t);
  const cloned = clone(dir, join(tempDir(t), 'clone'));
  const api = await serve(t, cloned);
  const body = await api.versions();
  assertVersions(cloned, body);
  assert.deepEqual(body, await source.versions());
  assert.deepEqual(await api.files(commits.last), await source.files(commits.last));
});

test('the default branch of a clone is origin/HEAD, whatever is checked out', async (t) => {
  const root = tempDir(t);
  const commits = makeRepo(join(root, 'source'));
  const dir = clone(join(root, 'source'), join(root, 'clone'));
  const api = await serve(t, dir);
  gitIn(dir, ['symbolic-ref', 'HEAD', 'refs/heads/elsewhere']);
  assert.equal((await api.versions()).defaultBranch, 'main');
  gitIn(dir, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  gitIn(dir, ['remote', 'set-head', 'origin', 'open/work']);
  const body = await api.versions();
  assertVersions(dir, body);
  assert.equal(body.defaultBranch, 'open/work');
  assert.equal(body.defaultSha, commits.open2);
});

test('an origin/HEAD that leads nowhere gives way to HEAD', async (t) => {
  const root = tempDir(t);
  const commits = makeRepo(join(root, 'source'));
  const dir = clone(join(root, 'source'), join(root, 'clone'));
  gitIn(dir, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/gone']);
  const body = await (await serve(t, dir)).versions();
  assertVersions(dir, body);
  assert.equal(body.defaultBranch, 'main');
  assert.equal(body.defaultSha, commits.last);
});

test('a local branch behind its remote counterpart is not a second branch', async (t) => {
  const root = tempDir(t);
  const source = join(root, 'source');
  const commits = makeRepo(source);
  const dir = clone(source, join(root, 'clone'));
  const newest = addCommit(source, { files: [['new.txt', 'new']] });
  gitIn(dir, ['fetch', '--quiet']);
  const body = await (await serve(t, dir)).versions();
  assertVersions(dir, body);
  assert.equal(body.defaultSha, newest);
  assert.deepEqual(find(body, newest).branches, ['main']);
  assert.deepEqual(find(body, commits.last).branches, []);
});

test('commits only a local branch has are listed next to its remote counterpart', async (t) => {
  const root = tempDir(t);
  const commits = makeRepo(join(root, 'source'));
  const dir = clone(join(root, 'source'), join(root, 'clone'));
  const local = addCommit(dir, { files: [['local.txt', 'local']] });
  const body = await (await serve(t, dir)).versions();
  assertVersions(dir, body); // the local commit has a branch, and no name is used twice
  assert.equal(body.defaultSha, commits.last);
  assert.deepEqual(find(body, commits.last).branches, ['main']);
  assert.equal(find(body, local).branches.length, 1);
});

test('refreshedAt is the time of the last refresh', async (t) => {
  const api = await serveOdd(t);
  const { status, json } = await api.post('/api/repos/demo/refresh');
  assert.equal(status, 200);
  assert.equal(json.changed, false);
  assert.equal(new Date(json.refreshedAt).toISOString(), json.refreshedAt);
  assert.equal((await api.versions()).refreshedAt, json.refreshedAt);
});

test('an empty repository has no versions and no default', async (t) => {
  const api = await serve(t, emptyRepo(t));
  const body = await api.versions();
  assert.deepEqual(Object.keys(body).sort(), ['defaultBranch', 'defaultSha', 'refreshedAt', 'versions']);
  assert.deepEqual(body.versions, []);
  assert.equal(body.defaultSha, null);
  assert.equal((await api.get(`/api/repos/demo/files/${'0'.repeat(40)}`)).status, 404);
});

// --- files

test('every file is listed with its size, odd names included', async (t) => {
  const { commits, ...api } = await serveOdd(t);
  const body = await api.files(commits.first);
  assert.deepEqual(Object.keys(body).sort(), ['files', 'sha']);
  assert.equal(body.sha, commits.first);
  assert.deepEqual(sorted(body.files), sorted(ODD_LISTED));

  const sizes = Object.fromEntries(body.files.map(({ path, size }) => [path, size]));
  assert.equal(sizes['empty.txt'], 0);
  assert.equal(sizes['big.bin'], BIG_FILE_SIZE);
  assert.equal(sizes.link, 'README.md'.length);
  assert.equal(sizes['vendor/library'], 0);
  assert.deepEqual(
    body.files.filter(({ path }) => path === 'names/caf\uFFFD.txt').map(({ size }) => size).sort((a, b) => a - b),
    ['latin-1\n'.length, 'latin-1 too\n'.length],
  );
});

test('in each directory files come first, then subdirectories, alphabetically', async (t) => {
  const paths = [
    'lib/z.txt', 'lib/a/deep/x.txt', 'lib/a/x.txt', 'lib/b.txt', 'lib-extra/a.txt', 'lib.d/a.txt', 'lib.txt', 'lib-extra.txt',
    'Makefile', 'makefile.old', 'zoo.txt', 'ćma.txt', 'cat.txt', 'dog.txt', 'Zed/a.txt', 'alpha/a.txt', 'file10.txt', 'file2.txt',
  ];
  const { commits, extra, ...api } = await serveOdd(t, (dir) => (
    addCommit(dir, { files: paths.map((path) => [`order/${path}`, 'x']) })
  ));
  for (const sha of [commits.first, commits.second, extra]) {
    const listed = pathsOf(await api.files(sha));
    assert.deepEqual(listed, inOrder(listed));
  }
  assert.deepEqual(
    pathsOf(await api.files(commits.second)).filter((path) => path.startsWith('src/')),
    ['src/app.mjs', 'src/Zebra.mjs', 'src/apple/seed.mjs'],
  );
});

test('a version without files is an empty list', async (t) => {
  const { commits, extra, ...api } = await serveOdd(t, (dir, { last }) => {
    const sha = commitTree(dir, gitIn(dir, ['hash-object', '-t', 'tree', '-w', '--stdin'], ''), last);
    gitIn(dir, ['update-ref', 'refs/heads/main', sha]);
    return sha;
  });
  assert.deepEqual(await api.files(extra), { sha: extra, files: [] });
  const { files } = await api.compare(commits.first, extra);
  assert.deepEqual(sorted(files), sorted(ODD_LISTED.map(({ path, size }) => ({ path, status: 'removed', fromSize: size, toSize: null }))));
});

// --- compare

test('compare lists every file of both versions with its status and sizes', async (t) => {
  const { commits, ...api } = await serveOdd(t);
  const body = await api.compare(commits.first, commits.second);
  assert.deepEqual(Object.keys(body).sort(), ['files', 'from', 'to']);
  assert.equal(body.from, commits.first);
  assert.equal(body.to, commits.second);
  const touched = new Set(FIRST_TO_SECOND.map(({ path }) => path));
  const untouched = ODD_LISTED.filter(({ path }) => !touched.has(path))
    .map(({ path, size }) => ({ path, status: 'same', fromSize: size, toSize: size }));
  assert.deepEqual(sorted(body.files), sorted([...FIRST_TO_SECOND, ...untouched]));
  assert.deepEqual(pathsOf(body), inOrder(pathsOf(body)));
});

test('comparing the other way round swaps added with removed and the sizes', async (t) => {
  const { commits, ...api } = await serveOdd(t);
  const there = await api.compare(commits.first, commits.second);
  const back = await api.compare(commits.second, commits.first);
  const opposite = { added: 'removed', removed: 'added', changed: 'changed', same: 'same' };
  assert.deepEqual(back, {
    from: commits.second,
    to: commits.first,
    files: there.files.map(({ path, status, fromSize, toSize }) => (
      { path, status: opposite[status], fromSize: toSize, toSize: fromSize }
    )),
  });
});

test('a version compared with itself is the same throughout', async (t) => {
  const { commits, ...api } = await serveOdd(t);
  const { files } = await api.files(commits.first);
  assert.deepEqual(await api.compare(commits.first, commits.first), {
    from: commits.first,
    to: commits.first,
    files: files.map(({ path, size }) => ({ path, status: 'same', fromSize: size, toSize: size })),
  });
});

test('versions on different branches can be compared', async (t) => {
  const { commits, ...api } = await serveOdd(t);
  const { files } = await api.compare(commits.last, commits.open2);
  assert.deepEqual(files.filter(({ status }) => status !== 'same'), [
    { path: 'CHANGES.md', status: 'removed', fromSize: 3, toSize: null },
    { path: 'feature/b.txt', status: 'removed', fromSize: 2, toSize: null },
    { path: 'open/one.txt', status: 'added', fromSize: null, toSize: 2 },
    { path: 'open/two.txt', status: 'added', fromSize: null, toSize: 2 },
    { path: 'src/app.mjs', status: 'changed', fromSize: 3, toSize: 22 },
  ]);
});

test('compare tells apart names that look alike, kinds of files and submodule versions', async (t) => {
  const [oneName] = ODD_FILES.at(-1);
  const { commits, extra, ...api } = await serveOdd(t, (dir) => {
    addCommit(dir, {
      files: [
        [oneName, 'now a longer text\n'],
        ['link', 'README.md'], // a plain file with what was the target of the link
        ['empty.txt/inside.txt', 'x'], // a directory in place of a file
      ],
    });
    return addCommit(dir, { files: [['vendor/library', 'ab'.repeat(20), SUBMODULE]] });
  });
  const { files } = await api.compare(commits.last, extra);
  assert.deepEqual(files.filter(({ status }) => status !== 'same'), [
    { path: 'empty.txt', status: 'removed', fromSize: 0, toSize: null },
    { path: 'link', status: 'changed', fromSize: 9, toSize: 9 },
    { path: 'empty.txt/inside.txt', status: 'added', fromSize: null, toSize: 1 },
    { path: 'names/caf\uFFFD.txt', status: 'changed', fromSize: 12, toSize: 18 },
    { path: 'vendor/library', status: 'changed', fromSize: 0, toSize: 0 },
  ]);
  assert.deepEqual(files.filter(({ path, status }) => path === 'names/caf\uFFFD.txt' && status === 'same'), [
    { path: 'names/caf\uFFFD.txt', status: 'same', fromSize: 8, toSize: 8 },
  ]);
});

// --- what is refused

function assertNotFound({ status, headers, json }, message) {
  assert.equal(status, 404, message);
  assert.match(headers['content-type'], /^application\/json; charset=utf-8$/i);
  assert.deepEqual(Object.keys(json), ['error'], message);
  assert.deepEqual(Object.keys(json.error).sort(), ['code', 'message'], message);
  assert.equal(json.error.code, 'not_found', message);
  assert.ok(typeof json.error.message === 'string' && json.error.message, message);
}

test('an unknown repository is not found', async (t) => {
  const { commits, ...api } = await serveOdd(t);
  for (const id of ['other', 'DEMO', 'demo%20', '__proto__', 'constructor', '..', '%2e%2e%2fdemo', '--output=x']) {
    for (const route of ['versions', 'sizes', `files/${commits.last}`, `compare/${commits.first}/${commits.last}`]) {
      assertNotFound(await api.get(`/api/repos/${id}/${route}`), `${id} ${route}`);
    }
    assertNotFound(await api.post(`/api/repos/${id}/refresh`), `${id} refresh`);
  }
});

test('anything but the full id of a listed version is not found, and leaves no trace', async (t) => {
  const { dir, commits, extra, ...api } = await serveOdd(t, (repo, { last }) => ({
    unreachable: commitTree(repo, `${last}^{tree}`, last),
    deleted: addCommit(repo, { ref: 'refs/heads/open/work' }),
    blob: gitIn(repo, ['rev-parse', 'main:README.md']),
    tree: gitIn(repo, ['rev-parse', 'main^{tree}']),
    tagObject: gitIn(repo, ['rev-parse', 'refs/tags/v1']),
  }));
  gitIn(dir, ['update-ref', 'refs/heads/open/work', commits.open2]);
  assert.equal(gitIn(dir, ['cat-file', '-t', extra.unreachable]), 'commit');
  assert.equal(gitIn(dir, ['cat-file', '-t', extra.deleted]), 'commit');

  const { last } = commits;
  const refused = {
    ...extra,
    unknown: 'ab'.repeat(20),
    zeros: '0'.repeat(40),
    uppercase: last.toUpperCase(),
    abbreviated: last.slice(0, 7),
    short: last.slice(0, 39),
    long: `${last}0`,
    'sha256 length': last + 'a'.repeat(24),
    'not hex': `${last.slice(0, 39)}g`,
    'line feed': `${last}%0a`,
    space: `%20${last}`,
    nul: `${last}%00`,
    'broken escape': '%',
    negated: `%5e${last}`,
    peeled: `${last}%5e%7bcommit%7d`,
    range: `${commits.first}..${last}`,
    head: 'HEAD',
    branch: 'main',
    tag: 'v1',
    'full ref': 'refs%2fheads%2fmain',
    option: '--output=x',
    'encoded option': '%2D%2Doutput%3Dx',
    'option of the same length': `--output=${'x'.repeat(31)}`,
    'branch like an option': '--upload-pack=pwned',
  };
  const before = snapshot(dir);
  for (const [name, sha] of Object.entries(refused)) {
    assertNotFound(await api.get(`/api/repos/demo/files/${sha}`), `files: ${name}`);
    assertNotFound(await api.get(`/api/repos/demo/compare/${sha}/${last}`), `compare from: ${name}`);
    assertNotFound(await api.get(`/api/repos/demo/compare/${last}/${sha}`), `compare to: ${name}`);
  }
  assert.deepEqual(snapshot(dir), before);
  assert.deepEqual(api.logs, []);
});

test('a version stops being found once its branch is gone', async (t) => {
  const { dir, commits, ...api } = await serveOdd(t);
  assert.equal((await api.files(commits.open2)).sha, commits.open2);
  gitIn(dir, ['update-ref', '-d', 'refs/heads/open/work']);
  assertNotFound(await api.get(`/api/repos/demo/files/${commits.open2}`));
  assert.equal(find(await api.versions(), commits.open2), undefined);
});

// --- kinds of repositories

test('a bare repository is read like any other', async (t) => {
  const { dir, commits, ...source } = await serveOdd(t);
  const bare = join(tempDir(t), 'bare.git');
  gitIn(dir, ['clone', '--quiet', '--bare', `file://${dir}`, bare]);
  const api = await serve(t, bare);
  assert.deepEqual(await api.versions(), await source.versions());
  assert.deepEqual(await api.compare(commits.first, commits.last), await source.compare(commits.first, commits.last));
});

test('a linked worktree shows the whole repository with its own HEAD', async (t) => {
  const { dir, commits, ...source } = await serveOdd(t);
  const linked = join(tempDir(t), 'linked');
  gitIn(dir, ['worktree', 'add', '--quiet', '--no-checkout', linked, 'open/work']);
  const api = await serve(t, linked);
  const body = await api.versions();
  assertVersions(dir, body);
  assert.equal(body.defaultBranch, 'open/work');
  assert.equal(body.defaultSha, commits.open2);
  assert.deepEqual(await api.files(commits.last), await source.files(commits.last));
});

// --- read-only

test('reading changes nothing in the repository', async (t) => {
  const { dir, commits, ...api } = await serveOdd(t, (repo) => gitIn(repo, ['read-tree', 'HEAD']));
  const before = snapshot(dir);
  for (const file of ['HEAD', 'config', 'index', 'refs/heads/main']) assert.ok(before[join(dir, '.git', file)], file);
  const objects = gitIn(dir, ['count-objects', '-v']);
  const { versions } = await api.versions();
  for (const { sha } of versions) {
    await api.files(sha);
    await api.compare(commits.first, sha);
  }
  assert.equal((await api.get('/api/repos/demo/sizes')).status, 200);
  assert.deepEqual(snapshot(dir), before);
  assert.equal(gitIn(dir, ['count-objects', '-v']), objects);
});

test('a clone that disappears gives internal errors which do not tell where it was', async (t) => {
  const { dir, get, post, logs } = await serveOdd(t);
  renameSync(join(dir, '.git'), join(dir, 'moved'));
  for (const response of [await get('/api/repos/demo/versions'), await post('/api/repos/demo/refresh')]) {
    assert.equal(response.status, 500);
    assert.deepEqual(response.json, { error: { code: 'internal', message: 'Internal error' } });
    assert.match(response.headers['content-security-policy'], /default-src 'none'/);
  }
  assert.equal(logs.length, 2);
});
