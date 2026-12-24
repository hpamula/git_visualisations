// GET /api/extensions: the ranking that gives extensions their colours.
import assert from 'node:assert/strict';
import { mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { extensionOf } from '../../public/extensions.mjs';
import { extensionShares, mostPopular } from '../../src/extensions.mjs';
import { openRepository } from '../../src/repository.mjs';
import { addCommit, gitIn, makeRepo, SUBMODULE } from '../support/make-repo.mjs';
import { clone, send, startServer, tempDir } from './helpers.mjs';
import { missingIn, setUp } from './remote.mjs';

/** A repository whose only commit has the given files. */
function repoWith(dir, paths) {
  mkdirSync(dir);
  gitIn(dir, ['init', '--quiet', '--initial-branch=main']);
  if (paths.length) {
    const files = paths.map((path) => (Array.isArray(path) ? path : [path, `${path}\n`]));
    gitIn(dir, ['-c', 'user.name=Ada Example', '-c', 'user.email=someone@example.com', 'commit', '--quiet', '--allow-empty', '-m', 'Start']);
    addCommit(dir, { files });
  }
  return dir;
}

async function serve(t, repos) {
  const dir = tempDir(t);
  const list = Object.entries(repos).map(([name, paths]) => ({ name, path: repoWith(join(dir, name), paths) }));
  const server = await startServer(t, { repos: list });
  const ask = async () => {
    const { status, json } = await server.get('/api/extensions');
    assert.equal(status, 200);
    assert.deepEqual(Object.keys(json), ['extensions']);
    return json.extensions;
  };
  return { ...server, dir, ask };
}

test('the extension of a name', () => {
  const expected = {
    'a.ts': 'ts', 'x/y.z/a.test.TS': 'ts', 'a.TAR.Gz': 'gz', '.config.json': 'json', 'a.ŻÓŁW': 'żółw', 'a. b': ' b',
    Makefile: null, '.gitignore': null, 'src/.env': null, 'x.y/name': null, 'name.': null, 'x/.': null,
  };
  for (const [path, extension] of Object.entries(expected)) assert.equal(extensionOf(path), extension, path);
});

test('ranking: every repository weighs the same, ties go alphabetically', () => {
  const shares = (object) => new Map(Object.entries(object));
  assert.deepEqual(mostPopular([shares({ big: 0.6, other: 0.4 }), shares({ other: 0.3 })], 5), ['other', 'big']);
  assert.deepEqual(mostPopular([shares({ b: 0.8 }), shares({ a: 0.1 }), shares({ a: 0.7 })], 5), ['a', 'b'],
    'a sum that is not exact in binary still ties');
  assert.deepEqual(mostPopular([shares({ f: 0.1, e: 0.1, d: 0.1, c: 0.1, b: 0.1, a: 0.1 })], 5), ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(mostPopular([], 5), []);
  assert.deepEqual([...extensionShares([
    { path: 'a.ts', isBlob: true }, { path: 'b', isBlob: true }, { path: 'c.git', isBlob: false },
  ])], [['ts', 0.5]]);
});

describe('GET /api/extensions', { concurrency: 4 }, () => {
  test('sums shares over repositories, at most five, lower case', async (t) => {
    const { ask } = await serve(t, {
      large: [...Array.from({ length: 30 }, (_, i) => `src/file${i}.py`), ...Array.from({ length: 10 }, (_, i) => `f${i}.md`)],
      small: ['a.TS', 'b.ts', 'c.Ts', 'd.md'],
      mixed: ['a.css', 'b.html', 'c.svg', 'd.js', 'Makefile', '.gitignore', 'README'],
    });
    // py 0.75, ts 0.75, md 0.5, then four extensions with 1/7 each.
    assert.deepEqual(await ask(), ['py', 'ts', 'md', 'css', 'html']);
  });

  test('files without an extension count in the size of a repository, submodules do not', async (t) => {
    const { ask } = await serve(t, {
      one: ['a.one', 'plain', '.hidden', 'end.'], // 1/4
      two: ['a.two', 'b.x', 'c.x', ['lib.two', '1234567890123456789012345678901234567890', SUBMODULE],
        ['lib.sub', '1234567890123456789012345678901234567890', SUBMODULE]], // two 1/3, x 2/3
    });
    assert.deepEqual(await ask(), ['x', 'two', 'one']);
  });

  test('an empty and a broken repository do not spoil the rest', async (t) => {
    const { ask, dir, logs } = await serve(t, { empty: [], broken: ['a.gone'], fine: ['a.ts'] });
    renameSync(join(dir, 'broken', '.git'), join(dir, 'broken', 'moved'));
    assert.deepEqual(await ask(), ['ts']);
    assert.ok(logs.length > 0, 'the failure is logged');
  });

  test('nothing to rank gives an empty list', async (t) => {
    const { ask } = await serve(t, { empty: [] });
    assert.deepEqual(await ask(), []);
    const none = await startServer(t, { repos: [] });
    assert.deepEqual((await none.get('/api/extensions')).json, { extensions: [] });
  });

  test('only the newest version of the default branch counts, and a new one is noticed', async (t) => {
    const { ask, dir } = await serve(t, { demo: ['a.old', 'b.old', 'c.kept'] });
    const path = join(dir, 'demo');
    gitIn(path, ['branch', 'aside']);
    addCommit(path, { ref: 'refs/heads/aside', files: [['x.aside', ''], ['y.aside', ''], ['z.aside', '']] });
    assert.deepEqual(await ask(), ['old', 'kept']);
    addCommit(path, { files: [['b.new', ''], ['c.new', '']], remove: ['a.old', 'b.old'] });
    assert.deepEqual(await ask(), ['new', 'kept']);
  });

  test('the result is remembered, and the history is not read', async (t) => {
    const dir = repoWith(join(tempDir(t), 'demo'), ['a.old']);
    const first = gitIn(dir, ['rev-parse', 'main']);
    addCommit(dir, { files: [['a.new', '']], remove: ['a.old'] });
    rmSync(join(dir, '.git', 'objects', first.slice(0, 2), first.slice(2)));
    const repository = await openRepository(dir);
    await assert.rejects(repository.versions(), 'the history cannot be read');
    const shares = await repository.extensionShares();
    assert.deepEqual([...shares], [['new', 1]]);
    assert.equal(await repository.extensionShares(), shares);
  });

  test('ranks the version that the list of versions calls the default', async (t) => {
    const dir = tempDir(t);
    const source = repoWith(join(dir, 'source'), ['a.old']);
    const target = clone(source, join(dir, 'clone'));
    const newest = addCommit(source, { files: [['a.new', '']], remove: ['a.old'] });
    gitIn(target, ['fetch', '--quiet', 'origin']); // the local branch stays behind
    const check = async (sha, extension) => {
      const repository = await openRepository(target);
      assert.deepEqual([...(await repository.extensionShares()).keys()], [extension]);
      assert.equal((await repository.versions()).defaultSha, sha);
    };
    await check(newest, 'new');
    gitIn(target, ['remote', 'set-head', 'origin', '--delete']);
    await check(newest, 'new');
    const own = addCommit(target, { files: [['a.own', '']], remove: ['a.old'] });
    await check(own, 'own');
    gitIn(target, ['update-ref', '-d', 'refs/remotes/origin/main']);
    await check(own, 'own');
    gitIn(target, ['checkout', '--quiet', '--detach', own]);
    await check(own, 'own');
  });

  test('of the repositories that are asked for', async (t) => {
    const server = await serve(t, { one: ['a.ts', 'b.ts'], two: ['a.py', 'b.css'], three: ['a.md'] });
    const ids = Object.fromEntries((await server.get('/api/repos')).json.repos.map(({ id, name }) => [name, id]));
    const ask = async (...names) => (await server.get(`/api/extensions?${names.map((name) => `repo=${encodeURIComponent(ids[name] ?? name)}`).join('&')}`));
    assert.deepEqual((await ask('one')).json, { extensions: ['ts'] });
    assert.deepEqual((await ask('two', 'one')).json, { extensions: ['ts', 'css', 'py'] });
    assert.deepEqual((await ask('three', 'three', 'two')).json, { extensions: ['md', 'css', 'py'] }, 'one asked for twice counts once');
    const { status, json } = await ask('one', 'nobody');
    assert.deepEqual([status, json.error.code], [404, 'not_found']);
  });

  test('needs a session and only answers GET', async (t) => {
    const server = await serve(t, { demo: ['a.ts'] });
    const { status, json } = await send(server.port, { path: '/api/extensions' });
    assert.deepEqual([status, json.error.code], [401, 'unauthorized']);
    assert.equal((await server.post('/api/extensions', '{}')).status, 404);
  });

  test('a partial clone is ranked without its contents and without the remote', async (t) => {
    const { target, commits, remote, server } = await setUp(t, { partial: true });
    const missing = missingIn(target, commits.last).length;
    assert.ok(missing > 20);
    const { status, json } = await server.get('/api/extensions');
    assert.equal(status, 200);
    assert.deepEqual(json.extensions, ['txt', 'mjs', 'md', 'bin', 'html']);
    assert.equal(remote.connections(), 0);
    assert.equal(missingIn(target, commits.last).length, missing);
  });
});
