// The size of every version at once, next to what git itself says about the files of each.
import assert from 'node:assert/strict';
import { readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { addCommit, gitIn, makeHistory, makeRepo, SUBMODULE } from '../support/make-repo.mjs';
import { clone, send, startServer, tempDir } from './helpers.mjs';
import { DEMO, getJson, missingBlobs, missingIn, refresh, setUp, shasOf } from './remote.mjs';

const LIBRARY = '1234567890123456789012345678901234567890';
const SAME = 'the same content\n'; // 17 bytes

/** Every kind of change that moves the size of a version, and some that must not. */
const HISTORY = [
  { name: 'start', files: [
    ['a.txt', 'aaaa\n'], ['one.txt', SAME], ['copies/two.txt', SAME], ['copies/three.txt', SAME], ['empty.txt', ''],
    ['run.sh', '#!/bin/sh\n', '100755'], ['link', 'a.txt', '120000'], ['vendor/library', LIBRARY, SUBMODULE],
    [`two\n${LIBRARY}\n:100644 lines`, 'a name like the output of git\n'],
  ] }, // 5 + 3 * 17 + 0 + 10 + 5 + 0 + 30
  { name: 'nothing', parents: ['start'] },
  { name: 'longer', parents: ['nothing'], files: [['a.txt', 'aaaa\nbbbb\n']] },
  { name: 'side', ref: 'refs/heads/side', parents: ['longer'], files: [['side.txt', 'side\n']], remove: ['copies/two.txt'] },
  { name: 'renamed', parents: ['longer'], files: [['moved/to/b.txt', 'aaaa\nbbbb\n']], remove: ['a.txt'] },
  { name: 'mode', parents: ['renamed'], files: [['run.sh', '#!/bin/sh\n']] },
  { name: 'one copy less', parents: ['mode'], remove: ['copies/three.txt'] },
  { name: 'other submodule', parents: ['one copy less'], files: [['vendor/library', 'ab'.repeat(20), SUBMODULE]] },
  { name: 'file for a submodule', parents: ['other submodule'], files: [['vendor/library', 'now a file\n']] },
  { name: 'submodule for a file', parents: ['file for a submodule'], files: [['vendor/library', LIBRARY, SUBMODULE]] },
  { name: 'directory for a file', parents: ['submodule for a file'], files: [['empty.txt/inside.txt', 'inside\n']] },
  { name: 'merged', parents: ['directory for a file', 'side'], files: [['side.txt', 'side\n']], remove: ['copies/two.txt'] },
  { name: 'merged into the side', ref: 'refs/heads/side', parents: ['side', 'mode'], files: [['only here.txt', 'conflict\n']] },
  { name: 'other root', ref: 'refs/heads/other', files: [['other.txt', SAME], ['link', 'elsewhere', '120000']] },
  { name: 'third root', ref: 'refs/heads/third', files: [['third.txt', '3\n']] },
  { name: 'roots merged', parents: ['merged', 'other root', 'third root'], files: [['other.txt', SAME], ['third.txt', '3\n']] },
  { name: 'emptied', ref: 'refs/heads/other', parents: ['other root'], remove: ['other.txt', 'link'] },
  { name: 'filled again', ref: 'refs/heads/other', parents: ['emptied'], files: [['other.txt', SAME]] },
  { name: 'last', parents: ['roots merged'], files: [['a.txt', 'aaaa\n']] },
];

/** What `git ls-tree -r -l` says about all files of a version together; a submodule has no size there. */
const sumOf = (dir, sha) => gitIn(dir, ['ls-tree', '-r', '-l', '-z', '--full-tree', sha]).split('\0').filter(Boolean)
  .map((record) => /^\d+ (\w+) [0-9a-f]{40} +(\d+|-)\t/.exec(record))
  .reduce((sum, [, type, size]) => sum + (type === 'commit' ? 0 : Number(size)), 0);

async function sizesOf(server) {
  const body = await getJson(server, '/sizes');
  assert.deepEqual(Object.keys(body), ['sizes']);
  for (const entry of body.sizes) assert.deepEqual(Object.keys(entry).sort(), ['sha', 'size']);
  return body.sizes;
}

/** Each version of the list has one size; `source` has all files, `target` perhaps only some of them. */
async function check(server, source, target = source) {
  const sizes = await sizesOf(server);
  const listed = shasOf(await getJson(server, '/versions'));
  assert.deepEqual(sizes.map(({ sha }) => sha).sort(), listed.toSorted());
  for (const { sha, size } of sizes) {
    assert.equal(size, missingIn(target, sha).length ? null : sumOf(source, sha), gitIn(source, ['log', '-1', '--format=%h %s', sha]));
  }
  return new Map(sizes.map(({ sha, size }) => [sha, size]));
}

async function serveHistory(t, { history = HISTORY, makeClone = (source) => source } = {}) {
  const dir = tempDir(t);
  const source = join(dir, 'source');
  const commits = makeHistory(source, history);
  const target = makeClone(source, join(dir, 'clone'));
  return { source, target, commits, server: await startServer(t, { repos: [{ name: 'demo', path: target }] }) };
}

// Mostly waiting for git, so the tests run side by side.
describe('sizes of versions', { concurrency: 4 }, () => {
  test('every version has the size of its files: merges, several roots, moves, copies, submodules', async (t) => {
    const { source, commits, server } = await serveHistory(t);
    const sizes = await check(server, source);
    assert.equal(sizes.size, HISTORY.length);
    const of = (name) => sizes.get(commits[name]);
    assert.equal(of('start'), 101, 'the same content counts once for every file');
    assert.equal(of('nothing'), 101);
    assert.equal(of('longer'), 106);
    for (const name of ['renamed', 'mode']) assert.equal(of(name), 106, name);
    assert.equal(of('one copy less'), 89);
    assert.equal(of('other submodule'), 89, 'a submodule has no content here');
    assert.equal(of('file for a submodule'), 100);
    assert.equal(of('submodule for a file'), 89);
    assert.equal(of('merged into the side'), 106 - 17 + 5 + 9, 'counted from its first parent');
    assert.equal(of('emptied'), 0);
    assert.equal(of('filled again'), 17);
  });

  test('the size of a version is the sum of the files it is shown with', async (t) => {
    const { server } = await serveHistory(t);
    for (const { sha, size } of await sizesOf(server)) {
      const { files } = await getJson(server, `/files/${sha}`);
      assert.equal(size, files.reduce((sum, file) => sum + file.size, 0), sha);
    }
  });

  test('odd names, big files and a branch named like an option', async (t) => {
    const { source, server } = await setUp(t);
    await check(server, source);
  });

  test('settings of the clone do not change what is counted', async (t) => {
    const { source, server } = await serveHistory(t);
    const before = await sizesOf(server);
    for (const [name, value] of Object.entries({
      'diff.renames': 'copies', 'diff.ignoreSubmodules': 'all', 'diff.submodule': 'log', 'diff.relative': 'true', 'diff.noprefix': 'true',
      'diff.external': 'false', 'core.abbrev': '7', 'core.quotePath': 'false', 'log.showRoot': 'false', 'log.diffMerges': 'off',
    })) gitIn(source, ['config', name, value]);
    const restarted = await startServer(t, { repos: [{ name: 'demo', path: source }] });
    assert.deepEqual(await sizesOf(restarted), before);
  });

  test('a repository without versions, and one more version at a time', async (t) => {
    const dir = join(tempDir(t), 'new');
    gitIn(tempDir(t), ['init', '--quiet', '--initial-branch=main', dir]);
    const server = await startServer(t, { repos: [{ name: 'demo', path: dir }] });
    assert.deepEqual(await sizesOf(server), []);
    const empty = gitIn(dir, ['-c', 'user.name=Ada', '-c', 'user.email=someone@example.com', 'commit-tree', '-m', 'Nothing yet',
      gitIn(dir, ['hash-object', '-t', 'tree', '-w', '--stdin'], '')]);
    gitIn(dir, ['update-ref', 'refs/heads/main', empty]);
    assert.deepEqual(await sizesOf(server), [{ sha: empty, size: 0 }]);
    const first = addCommit(dir, { files: [['a.txt', 'aaaa\n']] });
    assert.deepEqual(new Map((await sizesOf(server)).map(({ sha, size }) => [sha, size])), new Map([[empty, 0], [first, 5]]));
    gitIn(dir, ['update-ref', 'refs/heads/main', empty]);
    assert.deepEqual(await sizesOf(server), [{ sha: empty, size: 0 }], 'a version that is gone is not listed');
  });

  test('a shallow clone: the oldest version it has is counted whole', async (t) => {
    const { source, target, commits, server } = await serveHistory(t, {
      makeClone: (from, to) => {
        gitIn(from, ['clone', '--quiet', '--no-checkout', '--no-single-branch', '--depth=3', `file://${from}`, to]);
        return to;
      },
    });
    const sizes = await check(server, source, target);
    assert.ok(sizes.size < HISTORY.length, 'some versions are missing from the clone');
    assert.ok(!sizes.has(commits.start) && sizes.has(commits.last));
    const added = addCommit(source, { files: [['new.txt', 'new\n']] });
    await refresh(server);
    assert.equal((await check(server, source, target)).get(added), sizes.get(commits.last) + 4);
  });

  test('a shallow clone that got the rest of its history from elsewhere, with the same branches', async (t) => {
    const { source, target, server } = await serveHistory(t, {
      makeClone: (from, to) => {
        gitIn(from, ['clone', '--quiet', '--no-checkout', '--no-single-branch', '--depth=3', `file://${from}`, to]);
        return to;
      },
    });
    const listed = (await getJson(server, '/versions')).versions.length;
    assert.ok(listed < HISTORY.length);
    gitIn(target, ['fetch', '--quiet', '--unshallow']);
    assert.equal((await check(server, source, target)).size, HISTORY.length, 'and the list of versions has all of it');
  });

  test('a clone that borrows its objects from another one', async (t) => {
    const { source, target, server } = await serveHistory(t, {
      makeClone: (from, to) => {
        gitIn(from, ['clone', '--quiet', '--no-checkout', '--shared', from, to]);
        return to;
      },
    });
    assert.match(readFileSync(join(target, '.git/objects/info/alternates'), 'utf8'), /source/);
    await check(server, source, target);
  });

  test('a clone without file contents: unknown until versions are opened, and nothing is fetched for it', async (t) => {
    const { source, target, commits, remote, server, start } = await setUp(t, { partial: true });
    const missing = missingBlobs(target);
    const before = await check(server, source, target);
    assert.deepEqual([...new Set(before.values())], [null], 'every version has files without contents');
    assert.equal(remote.connections(), 0);
    assert.deepEqual(missingBlobs(target), missing);

    await getJson(server, `/files/${commits.first}`);
    assert.equal(remote.connections(), 1);
    const opened = await check(server, source, target);
    assert.equal(opened.get(commits.first), sumOf(source, commits.first));
    assert.equal(opened.get(commits.last), null);

    // A comparison brings two versions, and with them those that have no other files.
    await getJson(server, `/compare/${commits.second}/${commits.last}`);
    const compared = await check(server, source, target);
    for (const name of ['first', 'second', 'last', 'merge']) assert.equal(typeof compared.get(commits[name]), 'number', name);
    for (const name of ['open2', 'option']) assert.equal(compared.get(commits[name]), null, name);
    assert.equal(remote.connections(), 2);

    for (const sha of shasOf(await getJson(server, '/versions'))) await getJson(server, `/files/${sha}`);
    const connections = remote.connections();
    const all = await check(server, source, target);
    assert.ok(![...all.values()].includes(null));
    assert.deepEqual(await check(await start(), source, target), all, 'the same after a restart');
    assert.equal(remote.connections(), connections);
  });

  test('a clone without file contents: submodules are left out without reading their settings', async (t) => {
    const { source, target, commits, server } = await serveHistory(t, {
      history: [
        { name: 'start', files: [['a.txt', 'aaaa\n']] },
        { name: 'submodule', parents: ['start'], files: [
          ['.gitmodules', '[submodule "lib"]\n\tpath = lib\n\turl = ../lib\n'], ['lib', LIBRARY, SUBMODULE],
        ] },
        { name: 'last', parents: ['submodule'], files: [['a.txt', 'aaaa\nbbbb\n']] },
      ],
      makeClone: (from, to) => clone(from, to, { partial: true }),
    });
    const missing = missingBlobs(target);
    assert.deepEqual([...(await check(server, source, target)).values()], [null, null, null]);
    assert.deepEqual(missingBlobs(target), missing, 'nothing was fetched');
    await getJson(server, `/files/${commits.submodule}`);
    assert.equal((await check(server, source, target)).get(commits.submodule), sumOf(source, commits.submodule));
  });

  test('a clone without file contents and without its remote still answers', async (t) => {
    const { source, target, commits, server } = await setUp(t, { partial: true });
    await getJson(server, `/files/${commits.first}`);
    renameSync(source, `${source}-away`);
    const sizes = await check(server, `${source}-away`, target);
    assert.equal(typeof sizes.get(commits.first), 'number');
    assert.deepEqual(server.logs, []);
  });

  test('files that came to a partial clone from elsewhere are counted, too', async (t) => {
    const { source, target, commits, server } = await setUp(t, { partial: true });
    await sizesOf(server);
    gitIn(target, ['cat-file', '--batch-check'], missingIn(target, commits.last).join('\n') + '\n'); // git fetches what it is asked for
    assert.equal((await check(server, source, target)).get(commits.last), sumOf(source, commits.last));
  });

  for (const partial of [false, true]) {
    test(`new versions after a refresh: ${partial ? 'a clone without file contents' : 'a full clone'}`, async (t) => {
      const { source, target, commits, server } = await setUp(t, { partial });
      const before = await check(server, source, target);
      const added = addCommit(source, { files: [['new.txt', 'made-up news\n']], remove: ['README.md'] });
      gitIn(source, ['update-ref', '-d', 'refs/heads/open/work']);
      await refresh(server);
      const after = await check(server, source, target);
      assert.ok(after.has(added) && !before.has(added));
      assert.ok(before.has(commits.open2) && !after.has(commits.open2));
      assert.equal(after.get(added), partial ? null : before.get(commits.last) + 13 - '# Example\n\nLonger now.\n'.length);
      await getJson(server, `/files/${added}`);
      assert.equal((await check(server, source, target)).get(added), sumOf(source, added));
    });
  }

  test('questions asked at the same time get the same answer', async (t) => {
    const { source, server } = await serveHistory(t);
    const [one, ...others] = await Promise.all(Array.from({ length: 5 }, () => sizesOf(server)));
    for (const other of others) assert.deepEqual(other, one);
    await check(server, source);
  });

  test('without a session, for an unknown repository and at other addresses there are no sizes', async (t) => {
    const dir = join(tempDir(t), 'repo');
    const { last } = makeRepo(dir);
    const server = await startServer(t, { repos: [{ name: 'demo', path: dir }] });
    const refused = async (status, code, response) => {
      const { status: actual, json } = await response;
      assert.deepEqual([actual, json.error?.code, json.sizes], [status, code, undefined]);
    };
    await refused(401, 'unauthorized', send(server.port, { path: `${DEMO}/sizes` }));
    await refused(401, 'unauthorized', send(server.port, { path: `${DEMO}/sizes`, headers: { cookie: `${server.cookie}x` } }));
    await refused(404, 'not_found', server.get('/api/repos/other/sizes'));
    await refused(404, 'not_found', server.get(`${DEMO}/sizes/${last}`));
    await refused(404, 'not_found', server.post(`${DEMO}/sizes`));
  });
});
