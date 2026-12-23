// Refreshing from the remote, and what a refresh must leave alone.
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { addCommit, gitIn, makeRepo } from '../support/make-repo.mjs';
import { clone, startServer, tempDir } from './helpers.mjs';
import {
  assertFetchFailed, DEMO, getJson, isRunning, missingBlobs, missingIn, refresh, setUp, shasOf, sizeOf, unknownSizes, until,
} from './remote.mjs';

// Mostly waiting for git and for time limits, so the tests run side by side.
describe('refresh', { concurrency: 4 }, () => {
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

  test('a tag deleted on the remote stays in the clone', async (t) => {
    const { source, commits, server } = await setUp(t);
    gitIn(source, ['tag', '-d', 'v1']);
    await refresh(server);
    const { versions } = await getJson(server, '/versions');
    assert.deepEqual(versions.find(({ sha }) => sha === commits.second).tags, ['v1']);
  });

  test('a refresh keeps what other configured refspecs bring', async (t) => {
    const { source, target, commits, server } = await setUp(t);
    gitIn(source, ['update-ref', 'refs/pull/7/head', commits.feature2]);
    gitIn(target, ['config', '--add', 'remote.origin.fetch', '+refs/pull/*/head:refs/remotes/origin/pr/*']);
    gitIn(target, ['config', '--add', 'remote.origin.fetch', '+refs/tags/*:refs/tags/*']);
    gitIn(target, ['config', '--add', 'remote.origin.fetch', '^refs/heads/open/work']);
    const excluded = addCommit(source, { ref: 'refs/heads/open/work' });
    assert.equal((await refresh(server)).changed, true);
    assert.equal((await refresh(server)).changed, false);
    const { versions } = await getJson(server, '/versions');
    assert.deepEqual(versions.find(({ sha }) => sha === commits.feature2).branches, ['pr/7']);
    assert.ok(!versions.some(({ sha }) => sha === excluded));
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

  for (const [how, ending] of [['stopped', 'exec sleep 30'], ['broken', 'exit 1']]) {
    test(`a ${how} fetch leaves no half-received pack, but those of others stay`, async (t) => {
      const { dir, target, server } = await setUp(t, { repositoryOptions: { fetchTimeoutMs: 700 } });
      const packs = join(target, '.git/objects/pack');
      const script = join(dir, 'half');
      writeFileSync(script, `#!/bin/sh\ntouch '${packs}/tmp_pack_half' '${packs}/tmp_pack_growing'\n${ending}\n`, { mode: 0o755 });
      gitIn(target, ['config', 'remote.origin.uploadpack', script]);
      writeFileSync(join(packs, 'tmp_pack_old'), '');
      const growing = setInterval(() => {
        if (existsSync(join(packs, 'tmp_pack_growing'))) appendFileSync(join(packs, 'tmp_pack_growing'), 'more');
      }, 50);
      t.after(() => clearInterval(growing));
      assertFetchFailed(await server.post(`${DEMO}/refresh`));
      assert.deepEqual(readdirSync(packs).filter((name) => name.startsWith('tmp_')).sort(), ['tmp_pack_growing', 'tmp_pack_old']);
    });
  }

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

  test('a mirror clone with a refspec of its own for other refs still gets new branches', async (t) => {
    const makeClone = (source, target) => {
      gitIn(source, ['clone', '--quiet', '--mirror', `file://${source}`, target]);
      gitIn(target, ['config', '--add', 'remote.origin.fetch', '+refs/pull/*/head:refs/remotes/origin/pr/*']);
      return target;
    };
    const { source, target, server } = await setUp(t, { makeClone });
    const before = localBranches(target);
    const added = addCommit(source, {});
    assert.equal((await refresh(server)).changed, true);
    assert.equal((await getJson(server, '/versions')).defaultSha, added);
    assert.equal(localBranches(target), before);
  });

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
});
