// How much work and memory the sizes and the changes of all versions take: what was read once is not read again.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, test } from 'node:test';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { openRepository } from '../../src/repository.mjs';
import { addCommit, makeHistory, makeLargeRepo } from '../support/make-repo.mjs';
import { clone, startServer, tempDir } from './helpers.mjs';
import { DEMO, getJson, refresh, shasOf, until } from './remote.mjs';

// A git that writes down what it is asked for: every command, and every commit whose changes are read.
// While the file `broken` is there, it reads changes only once.
const bin = mkdtempSync(join(tmpdir(), 'git-visualisations-bin-'));
after(() => rmSync(bin, { recursive: true, force: true }));
const git = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
const [commands, commits, broken] = ['commands', 'commits', 'broken'].map((name) => join(bin, name));
writeFileSync(join(bin, 'git'), `#!/bin/sh
echo "$*" >> '${commands}'
case "$*" in
  *' diff-tree '*) if [ -e '${broken}' ] && [ -s '${commits}' ]; then exit 1; fi; tee -a '${commits}' | '${git}' "$@" ;;
  *) exec '${git}' "$@" ;;
esac
`, { mode: 0o755 });
process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;

const linesIn = (file) => readFileSync(file, 'utf8').split('\n').filter(Boolean);
const started = (command) => linesIn(commands).filter((line) => line.includes(` ${command} `)).length;
const readCommits = () => linesIn(commits).map((line) => line.split(' ')[0]);
const forget = () => [commands, commits].forEach((file) => writeFileSync(file, ''));

async function serve(t, { partial = false, count = 6 } = {}) {
  const dir = tempDir(t);
  const source = join(dir, 'source');
  const names = Array.from({ length: count }, (_, i) => `change ${i}`);
  makeHistory(source, names.map((name, i) => ({ name, parents: i ? [names[i - 1]] : [], files: [[`${i % 3}.txt`, `${name}\n`.repeat(1 + (i % 7))]] })));
  const target = clone(source, join(dir, 'clone'), { partial });
  const server = await startServer(t, { repos: [{ name: 'demo', path: target }] });
  const shas = shasOf(await getJson(server, '/versions'));
  forget();
  return { source, server, shas };
}

for (const [path, list] of [['/sizes', 'sizes'], ['/history', 'commits']]) {
  test(`${path}: after a refresh only the changes of new versions are read`, async (t) => {
    const { source, server, shas } = await serve(t);
    await getJson(server, path);
    assert.deepEqual(readCommits().sort(), shas.toSorted());
    await getJson(server, path);
    assert.equal(readCommits().length, shas.length, 'nothing new, nothing to read');
    forget();
    const added = addCommit(source, { files: [['new.txt', 'new\n']] });
    await refresh(server);
    assert.equal((await getJson(server, path))[list].length, shas.length + 1);
    assert.deepEqual(readCommits(), [added]);
  });

  test(`${path}: when git fails halfway, the next question goes on from there`, async (t) => {
    const { server, shas } = await serve(t, { count: 2100 });
    writeFileSync(broken, '');
    t.after(() => rmSync(broken, { force: true }));
    const { status, json } = await server.get(DEMO + path);
    assert.deepEqual([status, json.error.code], [500, 'internal']);
    assert.equal(server.logs.length, 1);
    assert.equal(readCommits().length, 2000);
    rmSync(broken);
    assert.equal((await getJson(server, path))[list].length, shas.length);
    assert.deepEqual(readCommits().sort(), shas.toSorted());
  });

  test(`${path}: a question that nobody waits for any more serves the next one`, async (t) => {
    const { server, shas } = await serve(t, { count: 2100 });
    const abandoned = httpRequest({ port: server.port, host: '127.0.0.1', path: DEMO + path, headers: { cookie: server.cookie } });
    abandoned.on('error', () => {}).end();
    await until(() => started('diff-tree') > 0, 'the changes are being read');
    abandoned.destroy();
    assert.equal((await getJson(server, path))[list].length, shas.length);
    assert.deepEqual(readCommits().sort(), shas.toSorted());
    assert.deepEqual(server.logs, []);
  });
}

test('in a clone without file contents every question looks for new contents, but reads the changes once', async (t) => {
  const { server, shas } = await serve(t, { partial: true });
  const unknown = async () => (await getJson(server, '/sizes')).sizes.filter(({ size }) => size === null).length;
  assert.equal(await unknown(), shas.length);
  await getJson(server, `/files/${shas[0]}`);
  assert.ok(await unknown() < shas.length);
  for (const sha of shas) await getJson(server, `/files/${sha}`);
  assert.equal(await unknown(), 0);
  assert.deepEqual(readCommits().sort(), shas.toSorted());
});

test('questions asked at the same time share the work', async (t) => {
  const askTogether = (server) => Promise.all(Array.from({ length: 5 }, () => getJson(server, '/sizes')));
  const { server, shas } = await serve(t);
  await askTogether(server);
  assert.deepEqual([started('diff-tree'), started('cat-file')], [1, 1]);
  assert.equal(readCommits().length, shas.length);

  const partial = await serve(t, { partial: true });
  await askTogether(partial.server);
  assert.equal(started('diff-tree'), 1);
  assert.ok(started('cat-file') <= 2, `${started('cat-file')}: once for the first question, once for all the others`);
});

test('questions about changes asked at the same time share the work', async (t) => {
  for (const partial of [false, true]) {
    const { server, shas } = await serve(t, { partial });
    const answers = await Promise.all(Array.from({ length: 5 }, () => getJson(server, '/history')));
    assert.ok(answers.every(({ commits: list }) => list.length === shas.length));
    assert.equal(started('diff-tree'), 1);
    assert.equal(readCommits().length, shas.length);
  }
});

test('a long history is read in parts', async (t) => {
  const { server, shas } = await serve(t, { count: 4500 });
  const { sizes } = await getJson(server, '/sizes');
  assert.equal(started('diff-tree'), 3);
  assert.deepEqual(readCommits().sort(), shas.toSorted());
  // Three files, each with the content of the last change made to it.
  const lengthOf = (i) => `change ${i}\n`.length * (1 + (i % 7));
  for (const i of [2, 1999, 2000, 2001, 4000, 4499]) {
    assert.equal(sizes.find(({ sha }) => sha === shas[4499 - i]).size, lengthOf(i) + lengthOf(i - 1) + lengthOf(i - 2), `version ${i}`);
  }

  forget();
  const { paths, commits: list } = await getJson(server, '/history');
  assert.equal(started('diff-tree'), 3);
  assert.deepEqual(readCommits().sort(), shas.toSorted());
  list.toReversed().forEach(({ sha, parents, added, changed, removed }, i) => {
    assert.deepEqual([sha, parents], [shas[4499 - i], i ? [shas[4500 - i]] : []]);
    const [names, others] = i < 3 ? [added, changed] : [changed, added];
    assert.deepEqual([names.map((number) => paths[number]), others, removed], [[`${i % 3}.txt`], [], []], `version ${i}`);
  });
});

test('reading again and again does not take more and more memory', async (t) => {
  setFlagsFromString('--expose-gc');
  const collect = runInNewContext('gc');
  const dir = join(tempDir(t), 'large');
  makeLargeRepo(dir, { files: 3000, commits: 2000 });
  const repository = await openRepository(dir);
  const used = async (i) => {
    addCommit(dir, { files: [['new.txt', `${i}\n`]] });
    await Promise.all([repository.versionSizes(), repository.fileHistory()]);
    collect();
    return process.memoryUsage().heapUsed / 1024 ** 2;
  };
  const before = await used(0);
  let last;
  for (let i = 1; i <= 8; i += 1) last = await used(i);
  t.diagnostic(`${before.toFixed(1)} MB, then ${last.toFixed(1)} MB`);
  assert.ok(last - before < 2, `${before.toFixed(1)} MB grew to ${last.toFixed(1)} MB`);
});
