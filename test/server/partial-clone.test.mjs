// Clones made with --filter=blob:none: when and how missing file contents are fetched.
import assert from 'node:assert/strict';
import { renameSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { gitIn } from '../support/make-repo.mjs';
import { clone } from './helpers.mjs';
import {
  assertFetchFailed, DEMO, getJson, isRunning, missingIn, refresh, setUp, sizeOf, unknownSizes, until,
} from './remote.mjs';

// Mostly waiting for git and for time limits, so the tests run side by side.
describe('partial clones', { concurrency: 4 }, () => {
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

  test('two versions asked for at the same time: what both have is fetched once', async (t) => {
    const { target, commits, remote, server } = await setUp(t, { partial: true });
    const onlyInFirst = missingIn(target, commits.first).filter((oid) => !missingIn(target, commits.last).includes(oid));
    const onlyInLast = missingIn(target, commits.last).filter((oid) => !missingIn(target, commits.first).includes(oid));
    assert.ok(onlyInFirst.length > 1 && onlyInLast.length > 1);

    const open = () => Promise.all([commits.first, commits.last].map((sha) => getJson(server, `/files/${sha}`)));
    const answers = await open();
    assert.deepEqual(answers.flatMap(unknownSizes), []);
    assert.equal(remote.connections(), 2);
    const objects = gitIn(target, ['cat-file', '--batch-all-objects', '--batch-check']).split('\n').length;
    const { count, 'in-pack': packed } = Object.fromEntries(
      gitIn(target, ['count-objects', '-v']).split('\n').map((line) => line.split(': ')),
    );
    assert.equal(Number(count) + Number(packed), objects, 'no object came twice');
    assert.deepEqual(await open(), answers);
    assert.equal(remote.connections(), 2);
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
    for (const sha of [commits.first, commits.last]) assert.deepEqual(unknownSizes(await getJson(server, `/files/${sha}`)), []);
    for (const path of ['/sizes', '/history']) await getJson(server, path);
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
    assert.equal(sizeOf(last, 'run.sh'), 10);
    for (const { path, id } of last.files) assert.match(id, /^[0-9a-f]{40}$/, `${path}: the id is known without the contents`);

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

  test('a version asked for before a refresh does not wait for it', async (t) => {
    const { commits, remote, server } = await setUp(t, { partial: true });
    remote.hold();
    const order = [];
    const reading = getJson(server, `/files/${commits.last}`).finally(() => order.push('files'));
    const refreshing = refresh(server).finally(() => order.push('refresh'));
    await remote.reached();
    remote.release();
    assert.deepEqual(unknownSizes(await reading), []);
    await refreshing;
    assert.deepEqual(order, ['files', 'refresh']);
  });

  test('blobs of a version nobody waits for any more are not fetched', async (t) => {
    const { target, commits, remote, server } = await setUp(t, { partial: true });
    remote.hold();
    const opened = getJson(server, `/files/${commits.open2}`);
    await remote.reached();
    const abandoned = httpRequest({ port: server.port, host: '127.0.0.1', path: `${DEMO}/files/${commits.first}`, headers: { cookie: server.cookie } });
    abandoned.on('error', () => {}).end();
    await getJson(server, '/versions'); // by now the server has the request
    abandoned.destroy();
    await getJson(server, '/versions'); // and knows that it was given up
    const wanted = getJson(server, `/files/${commits.last}`);
    remote.release();
    await opened;
    assert.deepEqual(unknownSizes(await wanted), []);
    assert.equal(remote.connections(), 2);
    assert.ok(missingIn(target, commits.first).length > 0);
  });

  test('a slow fetch does not keep the files waiting, and its result serves the next look', async (t) => {
    const { target, commits, remote, server } = await setUp(t, { partial: true, repositoryOptions: { sizeWaitMs: 200 } });
    remote.hold();
    assert.ok(unknownSizes(await getJson(server, `/files/${commits.last}`)).length > 20);
    remote.release();
    await until(() => missingIn(target, commits.last).length === 0, 'the blobs arrive');
    assert.deepEqual(unknownSizes(await getJson(server, `/files/${commits.last}`)), []);
    assert.equal(remote.connections(), 1);
  });

  test('a version that had to queue behind a slow fetch is fetched as well', async (t) => {
    const { target, commits, remote, server } = await setUp(t, { partial: true, repositoryOptions: { sizeWaitMs: 200 } });
    remote.hold();
    const answers = await Promise.all([commits.first, commits.last].map((sha) => getJson(server, `/files/${sha}`)));
    for (const answer of answers) assert.ok(unknownSizes(answer).length > 20);
    remote.release();
    await until(() => [commits.first, commits.last].every((sha) => missingIn(target, sha).length === 0), 'all blobs arrive');
    assert.equal(remote.connections(), 2);
  });

  test('what the remote says is logged on one line, without control characters or credentials', async (t) => {
    const { dir, target, commits, server } = await setUp(t, { partial: true });
    const script = join(dir, 'rude');
    writeFileSync(script, `#!/bin/sh\nprintf '\\033[2Jone\\nhttps://made-up:to/ken@example.com/x\\n' >&2\nexit 1\n`, { mode: 0o755 });
    gitIn(target, ['config', 'remote.origin.uploadpack', script]);
    await getJson(server, `/files/${commits.last}`);
    assertFetchFailed(await server.post(`${DEMO}/refresh`));
    assert.equal(server.logs.length, 2);
    for (const line of server.logs) {
      assert.match(line, /one https:\/\/example\.com/);
      assert.doesNotMatch(line, /\p{Cc}/u);
    }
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
});
