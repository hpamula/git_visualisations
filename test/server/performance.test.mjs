import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { gitIn, makeLargeRepo } from '../support/make-repo.mjs';
import { clone, startServer, tempDir } from './helpers.mjs';

const FILES = 3000;
const COMMITS = 2000;
const LIMIT_MS = 500;
const HISTORY_LIMIT_MS = 2000; // for reading all changes ever made, once; the files are shown without waiting for it

/** Asks a freshly started server twice, so that the first answer comes from nothing but the clone. */
async function measure(t, path, url) {
  const server = await startServer(t, { repos: [{ name: 'large', path }] });
  const answers = [];
  const times = [];
  for (let i = 0; i < 2; i++) {
    const start = performance.now();
    answers.push(await server.get(`/api/repos/large/${url}`));
    times.push(performance.now() - start);
  }
  t.diagnostic(`first ${times[0].toFixed(0)} ms, next ${times[1].toFixed(0)} ms`);
  assert.equal(answers[0].status, 200);
  assert.equal(answers[1].text, answers[0].text);
  return { json: answers[0].json, times };
}

function assertFast(times, limit = LIMIT_MS) {
  for (const time of times) assert.ok(time < limit, `took ${time.toFixed(0)} ms, the limit is ${limit} ms`);
}

async function checkAnswers(t, path, first, last) {
  await t.test('list of versions', async (t) => {
    const { json, times } = await measure(t, path, 'versions');
    assert.equal(json.versions.length, COMMITS);
    assert.equal(json.defaultSha, last);
    assert.equal(json.versions[0].sha, last);
    assert.equal(json.versions.at(-1).sha, first);
    assertFast(times);
  });

  await t.test('list of files', async (t) => {
    const { json, times } = await measure(t, path, `files/${last}`);
    assert.equal(json.files.length, FILES);
    assert.ok(json.files.every((file) => file.size > 0));
    assertFast(times);
  });

  await t.test('sizes of all versions', async (t) => {
    const { json, times } = await measure(t, path, 'sizes');
    assert.equal(json.sizes.length, COMMITS);
    assert.ok(json.sizes.every(({ size }) => size > 0));
    assertFast(times.slice(0, 1), HISTORY_LIMIT_MS);
    assertFast(times.slice(1));
  });

  await t.test('changes of all versions', async (t) => {
    const { json, times } = await measure(t, path, 'history');
    assert.equal(json.paths.length, FILES);
    assert.equal(json.commits.length, COMMITS);
    assert.equal(json.commits.at(-1).added.length, FILES);
    // Every commit after the first one changes a different file.
    assert.equal(new Set(json.commits.flatMap(({ changed }) => changed)).size, COMMITS - 1);
    assertFast(times.slice(0, 1), HISTORY_LIMIT_MS);
    assertFast(times.slice(1));
  });
}

test(`${FILES} files and ${COMMITS} commits are read quickly`, async (t) => {
  const dir = tempDir(t);
  const source = join(dir, 'source');
  const last = makeLargeRepo(source, { files: FILES, commits: COMMITS });
  const first = gitIn(source, ['rev-list', '--max-parents=0', 'main']);

  await t.test('in a full repository', (t) => checkAnswers(t, source, first, last));

  await t.test('in a partial clone that already has the blobs', async (t) => {
    const partial = clone(source, join(dir, 'partial'), { partial: true });
    const missing = () => gitIn(partial, ['rev-list', '--objects', '--no-walk', '--missing=print', first, last])
      .split('\n').filter((line) => line.startsWith('?')).length;
    assert.equal(missing(), FILES + COMMITS - 1);

    const server = await startServer(t, { repos: [{ name: 'large', path: partial }] });
    const start = performance.now();
    const answers = await Promise.all([first, last].map((sha) => server.get(`/api/repos/large/files/${sha}`)));
    assert.deepEqual(answers.map(({ status }) => status), [200, 200]);
    t.diagnostic(`fetching the blobs of both versions: ${(performance.now() - start).toFixed(0)} ms`);
    assert.equal(missing(), 0);

    await checkAnswers(t, partial, first, last);
  });
});
