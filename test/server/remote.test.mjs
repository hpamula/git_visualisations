// Partial clones and refreshing. The remote is a local repository behind file://.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { addCommit, gitIn, makeRepo } from '../support/make-repo.mjs';
import { clone, startServer, tempDir } from './helpers.mjs';

const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;
const DEMO = '/api/repos/demo';

async function until(condition, what) {
  const deadline = Date.now() + 10_000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, `gave up waiting until ${what}`);
    await delay(10);
  }
}

/** Makes the clone reach its remote through a script that logs every connection and can hold it. */
function watchRemote(dir, target) {
  const log = join(dir, 'connections');
  const barrier = join(dir, 'hold');
  const script = join(dir, 'upload-pack');
  writeFileSync(log, '');
  writeFileSync(script, `#!/bin/sh
echo $$ >> '${log}'
while [ -e '${barrier}' ]; do sleep 0.02; done
exec git upload-pack "$@"
`, { mode: 0o755 });
  gitIn(target, ['config', 'remote.origin.uploadpack', script]);
  const pids = () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map(Number);
  return {
    pids,
    connections: () => pids().length,
    hold: () => writeFileSync(barrier, ''),
    release: () => rmSync(barrier),
    reached: () => until(() => pids().length > 0, 'the remote is contacted'),
  };
}

/** A made-up remote, its clone and a server showing the clone as "demo". */
async function setUp(t, { partial = false, makeClone = clone, repositoryOptions } = {}) {
  const dir = tempDir(t);
  const source = join(dir, 'source');
  const commits = makeRepo(source);
  const target = makeClone(source, join(dir, 'clone'), { partial });
  const remote = watchRemote(dir, target);
  const start = () => startServer(t, { repos: [{ name: 'demo', path: target }], repositoryOptions });
  return { dir, source, target, commits, remote, start, server: await start() };
}

async function getJson(server, path) {
  const response = await server.get(DEMO + path);
  assert.equal(response.status, 200, response.text);
  return response.json;
}

async function refresh(server) {
  const response = await server.post(`${DEMO}/refresh`);
  assert.equal(response.status, 200, response.text);
  assert.match(response.json.refreshedAt, ISO);
  return response.json;
}

function assertFetchFailed(response) {
  assert.equal(response.status, 502);
  assert.equal(response.json.error.code, 'fetch_failed');
}

/** Blobs the clone does not have, of the given versions or of all of them. */
function missingBlobs(target, revisions = ['--all']) {
  return gitIn(target, ['rev-list', '--objects', '--missing=print', ...revisions])
    .split('\n').filter((line) => line.startsWith('?')).map((line) => line.slice(1));
}

const missingIn = (target, sha) => missingBlobs(target, ['--no-walk', sha]);
const shasOf = ({ versions }) => versions.map(({ sha }) => sha);
const sizeOf = ({ files }, path) => files.find((file) => file.path === path).size;
const unknownSizes = ({ files }) => files.filter(({ size }) => size === null).map(({ path }) => path);

// --- reading

test('a fresh partial clone lists every version without contacting the remote', async (t) => {
  const { source, remote, server } = await setUp(t, { partial: true });
  const { versions, refreshedAt } = await getJson(server, '/versions');
  assert.deepEqual(versions.map(({ sha }) => sha).sort(), gitIn(source, ['rev-list', '--all']).split('\n').sort());
  assert.equal(refreshedAt, null);
  assert.equal(remote.connections(), 0);
});

test('opening a version of a partial clone fetches all missing blobs in one connection', async (t) => {
  const { target, commits, remote, server } = await setUp(t, { partial: true });
  assert.ok(missingIn(target, commits.first).length > 20);

  const first = await getJson(server, `/files/${commits.first}`);
  assert.equal(remote.connections(), 1);
  assert.deepEqual(unknownSizes(first), []);
  assert.equal(sizeOf(first, 'README.md'), 10);
  assert.equal(sizeOf(first, 'empty.txt'), 0);
  assert.deepEqual(missingIn(target, commits.first), []);

  assert.deepEqual(await getJson(server, `/files/${commits.first}`), first);
  assert.equal(remote.connections(), 1);
});

test('blobs fetched once are not fetched again after a restart', async (t) => {
  const { commits, remote, server, start } = await setUp(t, { partial: true });
  const before = await getJson(server, `/files/${commits.first}`);
  assert.deepEqual(await getJson(await start(), `/files/${commits.first}`), before);
  assert.equal(remote.connections(), 1);
});

test('comparing two versions of a partial clone needs one connection', async (t) => {
  const { target, commits, remote, server } = await setUp(t, { partial: true });
  const onlyInFirst = missingIn(target, commits.first).filter((oid) => !missingIn(target, commits.last).includes(oid));
  const onlyInLast = missingIn(target, commits.last).filter((oid) => !missingIn(target, commits.first).includes(oid));
  assert.ok(onlyInFirst.length > 1 && onlyInLast.length > 1);

  const { files } = await getJson(server, `/compare/${commits.first}/${commits.last}`);
  assert.equal(remote.connections(), 1);
  for (const { path, status, fromSize, toSize } of files) {
    assert.equal(fromSize === null, status === 'added', path);
    assert.equal(toSize === null, status === 'removed', path);
  }
  await getJson(server, `/compare/${commits.last}/${commits.first}`);
  await getJson(server, `/files/${commits.last}`);
  assert.equal(remote.connections(), 1);
});

test('two simultaneous requests for a version fetch its blobs once', async (t) => {
  const { commits, remote, server } = await setUp(t, { partial: true });
  remote.hold();
  const requests = [1, 2].map(() => getJson(server, `/files/${commits.last}`));
  await remote.reached();
  await getJson(server, '/versions'); // gives the second request time to get in the queue
  remote.release();
  const [one, two] = await Promise.all(requests);
  assert.deepEqual(unknownSizes(one), []);
  assert.deepEqual(two, one);
  assert.equal(remote.connections(), 1);
});

test('reading a full clone never contacts the remote', async (t) => {
  const { commits, remote, server } = await setUp(t);
  await getJson(server, '/versions');
  assert.deepEqual(unknownSizes(await getJson(server, `/files/${commits.first}`)), []);
  await getJson(server, `/compare/${commits.first}/${commits.last}`);
  assert.equal(remote.connections(), 0);
});

test('without the remote only the sizes of missing blobs are unknown, until it is back', async (t) => {
  const { source, target, commits, server, start } = await setUp(t, { partial: true });
  const complete = await getJson(server, `/files/${commits.first}`);
  const away = `${source}-away`;
  renameSync(source, away);
  const offline = await start(); // knows only what is on disk

  assert.equal((await getJson(offline, '/versions')).defaultSha, commits.last);
  assert.deepEqual(await getJson(offline, `/files/${commits.first}`), complete);
  const last = await getJson(offline, `/files/${commits.last}`);
  assert.deepEqual(unknownSizes(last).sort(), [
    'CHANGES.md', 'README.md', 'feature/a.txt', 'feature/b.txt', 'level1/depth1.txt',
    'src/Zebra.mjs', 'src/app.mjs', 'src/apple/seed.mjs',
  ]);
  const { files } = await getJson(offline, `/compare/${commits.first}/${commits.last}`);
  const find = (path) => files.find((file) => file.path === path);
  assert.deepEqual(find('README.md'), { path: 'README.md', status: 'changed', fromSize: 10, toSize: null });
  assert.deepEqual(find('run.sh'), { path: 'run.sh', status: 'changed', fromSize: 10, toSize: 10 });

  assertFetchFailed(await offline.post(`${DEMO}/refresh`));
  const { defaultSha, refreshedAt } = await getJson(offline, '/versions');
  assert.equal(defaultSha, commits.last);
  assert.equal(refreshedAt, null);
  assert.deepEqual(await getJson(offline, `/files/${commits.last}`), last);

  renameSync(away, source);
  assert.equal((await refresh(offline)).changed, false);
  assert.deepEqual(unknownSizes(await getJson(offline, `/files/${commits.last}`)), []);
  assert.deepEqual(missingIn(target, commits.last), []);
});

// --- refreshing

test('a refresh brings a new commit, which becomes the default version', async (t) => {
  const { source, commits, server } = await setUp(t);
  const before = await getJson(server, '/versions');
  assert.equal(before.refreshedAt, null);
  assert.equal(before.defaultSha, commits.last);

  const added = addCommit(source, { subject: 'Brand new', files: [['new.txt', 'new\n']] });
  assert.equal((await server.get(`${DEMO}/files/${added}`)).status, 404);
  const { changed, refreshedAt } = await refresh(server);
  assert.equal(changed, true);
  const after = await getJson(server, '/versions');
  assert.equal(after.refreshedAt, refreshedAt);
  assert.equal(after.defaultSha, added);
  assert.equal(after.defaultBranch, 'main');
  assert.equal(after.versions[0].sha, added);
  assert.deepEqual(after.versions[0].branches, ['main']);
  assert.equal(sizeOf(await getJson(server, `/files/${added}`), 'new.txt'), 4);
});

test('a refresh with nothing new reports no change', async (t) => {
  const { server } = await setUp(t);
  const before = await getJson(server, '/versions');
  const { changed, refreshedAt } = await refresh(server);
  assert.equal(changed, false);
  assert.deepEqual(await getJson(server, '/versions'), { ...before, refreshedAt });
});

test('a refresh keeps a partial clone partial', async (t) => {
  const { source, target, commits, remote, server } = await setUp(t, { partial: true });
  const config = readFileSync(join(target, '.git/config'), 'utf8');
  assert.match(config, /partialclonefilter = blob:none/i);
  const missingBefore = missingBlobs(target);

  const added = addCommit(source, { files: [['new/a.txt', 'made-up a\n'], ['new/b.txt', 'made-up b\n']] });
  assert.equal((await refresh(server)).changed, true);
  assert.equal(remote.connections(), 1);
  const newBlobs = ['a', 'b'].map((name) => gitIn(source, ['rev-parse', `${added}:new/${name}.txt`]));
  assert.deepEqual(missingBlobs(target).sort(), [...missingBefore, ...newBlobs].sort());

  assert.deepEqual(unknownSizes(await getJson(server, `/files/${added}`)), []);
  assert.equal(remote.connections(), 2);
  assert.ok(missingIn(target, commits.first).length > 0, 'other versions are still not fetched');
  assert.equal(readFileSync(join(target, '.git/config'), 'utf8'), config);
});

test('after a force-push the old commit is gone and the new one is there', async (t) => {
  const { source, commits, server } = await setUp(t);
  assert.equal((await server.get(`${DEMO}/files/${commits.open2}`)).status, 200);
  gitIn(source, ['update-ref', 'refs/heads/open/work', commits.third]);
  const rewritten = addCommit(source, { ref: 'refs/heads/open/work', subject: 'Rewritten' });

  assert.equal((await refresh(server)).changed, true);
  const history = await getJson(server, '/versions');
  assert.ok(!shasOf(history).includes(commits.open2));
  assert.deepEqual(history.versions.find(({ sha }) => sha === rewritten).branches, ['open/work']);
  for (const path of [`/files/${commits.open2}`, `/compare/${commits.open2}/${rewritten}`]) {
    const gone = await server.get(DEMO + path);
    assert.equal(gone.status, 404);
    assert.equal(gone.json.error.code, 'not_found');
  }
  assert.equal((await server.get(`${DEMO}/files/${rewritten}`)).status, 200);
});

test('a force-push to the default branch moves the default version', async (t) => {
  const { source, commits, server } = await setUp(t);
  gitIn(source, ['update-ref', 'refs/heads/main', commits.second]);
  const rewritten = addCommit(source, { subject: 'Rewritten' });
  assert.equal((await refresh(server)).changed, true);
  const { defaultSha, defaultBranch, versions } = await getJson(server, '/versions');
  assert.equal(defaultSha, rewritten);
  assert.equal(defaultBranch, 'main');
  assert.equal(versions.find(({ sha }) => sha === rewritten).branch, null);
});

test('a branch deleted on the remote disappears', async (t) => {
  const { source, commits, server } = await setUp(t);
  gitIn(source, ['update-ref', '-d', 'refs/heads/open/work']);
  assert.equal((await refresh(server)).changed, true);
  const { versions } = await getJson(server, '/versions');
  assert.ok(!versions.some(({ sha }) => sha === commits.open2));
  assert.ok(!versions.some(({ branch, branches }) => branch === 'open/work' || branches.includes('open/work')));
  assert.ok(versions.some(({ sha }) => sha === commits.option), 'the other branch stays');
});

test('a branch can be replaced by one nested under its name', async (t) => {
  const { source, commits, server } = await setUp(t);
  gitIn(source, ['update-ref', '-d', 'refs/heads/open/work']);
  gitIn(source, ['update-ref', 'refs/heads/open/work/nested', commits.open2]);
  assert.equal((await refresh(server)).changed, true);
  const { versions } = await getJson(server, '/versions');
  assert.deepEqual(versions.find(({ sha }) => sha === commits.open2).branches, ['open/work/nested']);
});

test('new and moved tags arrive with a refresh', async (t) => {
  const { source, commits, server } = await setUp(t);
  const tagsOf = async (sha) => (await getJson(server, '/versions')).versions.find((version) => version.sha === sha).tags;
  assert.deepEqual(await tagsOf(commits.last), ['v2']);

  gitIn(source, ['update-ref', 'refs/tags/v2', commits.third]);
  assert.equal((await refresh(server)).changed, true);
  assert.deepEqual(await tagsOf(commits.last), []);
  assert.deepEqual(await tagsOf(commits.third), ['v2']);

  gitIn(source, ['update-ref', 'refs/tags/v3', commits.last]);
  assert.equal((await refresh(server)).changed, true);
  assert.deepEqual(await tagsOf(commits.last), ['v3']);
});

test('a tag brings a commit that is on no branch', async (t) => {
  const { source, server } = await setUp(t);
  gitIn(source, ['branch', 'temporary', 'main']);
  const released = addCommit(source, { ref: 'refs/heads/temporary', subject: 'Only tagged' });
  gitIn(source, ['tag', 'v9', released]);
  gitIn(source, ['branch', '-D', 'temporary']);
  assert.equal((await refresh(server)).changed, true);
  const version = (await getJson(server, '/versions')).versions.find(({ sha }) => sha === released);
  assert.deepEqual(version.tags, ['v9']);
});

test('the default branch is found again after it was renamed on the remote', async (t) => {
  const { source, target, server } = await setUp(t);
  gitIn(source, ['branch', '-m', 'main', 'trunk']);
  const added = addCommit(source, { ref: 'refs/heads/trunk', subject: 'On trunk' });
  assert.equal((await refresh(server)).changed, true);
  const { defaultBranch, defaultSha } = await getJson(server, '/versions');
  assert.equal(defaultBranch, 'trunk');
  assert.equal(defaultSha, added);
  assert.equal(gitIn(target, ['symbolic-ref', 'refs/remotes/origin/HEAD']), 'refs/remotes/origin/trunk');
  assert.equal((await refresh(server)).changed, false);
});

test('refreshing a repository without a remote succeeds and changes nothing', async (t) => {
  const source = join(tempDir(t), 'source');
  const commits = makeRepo(source);
  const server = await startServer(t, { repos: [{ name: 'demo', path: source }] });
  assert.equal((await refresh(server)).changed, false);
  assert.equal((await getJson(server, '/versions')).defaultSha, commits.last);
});

test('two refreshes at once share one connection and its result', async (t) => {
  const { source, remote, server } = await setUp(t);
  addCommit(source, {});
  remote.hold();
  const requests = [1, 2].map(() => refresh(server));
  await remote.reached();
  await getJson(server, '/versions'); // gives the second request time to join
  remote.release();
  const [one, two] = await Promise.all(requests);
  assert.equal(one.changed, true);
  assert.deepEqual(two, one);
  assert.equal(remote.connections(), 1);
});

test('reads answer while a refresh is under way', async (t) => {
  const { source, commits, remote, server } = await setUp(t);
  addCommit(source, {});
  remote.hold();
  let finished = false;
  const refreshing = refresh(server).finally(() => {
    finished = true;
  });
  await remote.reached();
  assert.equal((await getJson(server, '/versions')).defaultSha, commits.last);
  assert.deepEqual(unknownSizes(await getJson(server, `/files/${commits.last}`)), []);
  await getJson(server, `/compare/${commits.first}/${commits.last}`);
  assert.equal(finished, false);
  remote.release();
  assert.equal((await refreshing).changed, true);
});

test('a refresh that hangs is stopped at the time limit and leaves nothing behind', async (t) => {
  const { source, target, commits, remote, server } = await setUp(t, { repositoryOptions: { fetchTimeoutMs: 1500 } });
  const added = addCommit(source, {});
  remote.hold();
  assertFetchFailed(await server.post(`${DEMO}/refresh`));

  assert.equal(remote.connections(), 1);
  await until(() => !isRunning(remote.pids()[0]), 'the connection is gone');
  const locks = readdirSync(join(target, '.git'), { recursive: true }).filter((name) => name.endsWith('.lock'));
  assert.deepEqual(locks, []);
  assert.equal((await getJson(server, '/versions')).defaultSha, commits.last);

  remote.release();
  assert.equal((await refresh(server)).changed, true);
  assert.equal((await getJson(server, '/versions')).defaultSha, added);
});

test('a connection that ignores the request to stop is killed', async (t) => {
  const { dir, target, remote, server } = await setUp(t, { repositoryOptions: { fetchTimeoutMs: 500 } });
  const stubborn = join(dir, 'stubborn');
  writeFileSync(stubborn, `#!/bin/sh\ntrap '' TERM\n. '${join(dir, 'upload-pack')}'\n`, { mode: 0o755 });
  gitIn(target, ['config', 'remote.origin.uploadpack', stubborn]);
  remote.hold();
  assertFetchFailed(await server.post(`${DEMO}/refresh`));
  assert.equal(remote.connections(), 1);
  await until(() => !isRunning(remote.pids()[0]), 'the connection is killed');
});

test('opening a version while the remote hangs ends at the time limit with unknown sizes', async (t) => {
  const { commits, remote, server } = await setUp(t, { partial: true, repositoryOptions: { fetchTimeoutMs: 1500 } });
  remote.hold();
  const { files } = await getJson(server, `/files/${commits.last}`);
  assert.ok(files.filter(({ size }) => size === null).length > 20);
  await until(() => !remote.pids().some(isRunning), 'the connection is gone');

  remote.release();
  await refresh(server);
  assert.deepEqual(unknownSizes(await getJson(server, `/files/${commits.last}`)), []);
});

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// --- what a refresh must leave alone

const localBranches = (target) => gitIn(target, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads']);

test('a refresh changes neither local branches, HEAD, the index nor the working tree', async (t) => {
  const makeClone = (source, target) => {
    gitIn(source, ['clone', '--quiet', `file://${source}`, target]);
    return target;
  };
  const { source, target, server } = await setUp(t, { makeClone });
  gitIn(target, ['branch', 'mine', 'HEAD~1']);
  writeFileSync(join(target, 'CHANGES.md'), 'staged\n');
  gitIn(target, ['add', 'CHANGES.md']);
  writeFileSync(join(target, 'README.md'), 'edited\n');
  writeFileSync(join(target, 'untracked.txt'), 'mine\n');
  const state = () => ({
    index: readFileSync(join(target, '.git/index'), 'base64'),
    head: readFileSync(join(target, '.git/HEAD'), 'utf8'),
    branches: localBranches(target),
    status: gitIn(target, ['--no-optional-locks', 'status', '--porcelain']),
    readme: readFileSync(join(target, 'README.md'), 'utf8'),
  });
  const before = state();
  assert.match(before.status, /M {2}CHANGES\.md\n M README\.md\n\?\? untracked\.txt/);

  const added = addCommit(source, { files: [['README.md', 'from the remote\n'], ['more.txt', 'more\n']] });
  assert.equal((await refresh(server)).changed, true);
  assert.equal((await getJson(server, '/versions')).defaultSha, added);
  assert.deepEqual(state(), before);
  assert.ok(!existsSync(join(target, 'more.txt')));
});

const bareClone = (source, target) => {
  gitIn(source, ['clone', '--quiet', '--bare', `file://${source}`, target]);
  return target;
};

for (const [kind, makeClone] of [['clone', clone], ['bare clone', bareClone]]) {
  for (const refspec of ['+refs/heads/*:refs/heads/*', '+refs/*:refs/*']) {
    test(`local branches stay in place in a ${kind} set to fetch ${refspec}`, async (t) => {
      const { source, target, commits, server } = await setUp(t, { makeClone });
      gitIn(target, ['config', 'remote.origin.fetch', refspec]);
      gitIn(target, ['branch', 'mine', commits.first]);
      const before = localBranches(target);
      const added = addCommit(source, {});
      assert.equal((await refresh(server)).changed, true);
      assert.equal((await getJson(server, '/versions')).defaultSha, added);
      assert.equal(localBranches(target), before);
    });
  }
}

test('a remote address cannot run a command', async (t) => {
  const { dir, target, commits, server } = await setUp(t, { partial: true });
  const marker = join(dir, 'pwned');
  gitIn(target, ['config', 'protocol.ext.allow', 'always']);
  gitIn(target, ['config', 'remote.origin.url', `ext::touch ${marker}`]);
  // Proves that the address is dangerous: plain git does run it.
  assert.throws(() => gitIn(target, ['fetch', 'origin']));
  assert.ok(existsSync(marker));
  rmSync(marker);

  assertFetchFailed(await server.post(`${DEMO}/refresh`));
  assert.ok(unknownSizes(await getJson(server, `/files/${commits.first}`)).length > 20);
  assert.ok(!existsSync(marker));
});
