// Which files every commit changed, next to the file lists that git gives for it and for its first parent.
import assert from 'node:assert/strict';
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { describeChanges, readFileChanges } from '../../src/changes.mjs';
import { git } from '../../src/git.mjs';
import { addCommit, gitIn, makeHistory, makeRepo, ODD_FILES, SUBMODULE } from '../support/make-repo.mjs';
import { clone, send, startServer, tempDir } from './helpers.mjs';
import { DEMO, getJson, missingBlobs, refresh, setUp, shasOf } from './remote.mjs';

const LIBRARY = '1234567890123456789012345678901234567890';
const KINDS = ['added', 'changed', 'removed'];
const NOTHING = { added: [], changed: [], removed: [] };
const [ONE_NAME, OTHER_NAME] = ODD_FILES.slice(-2).map(([path]) => path); // shown alike

const HISTORY = [
  { name: 'start', files: [
    ['a.txt', 'a\n'], ['b.txt', 'b\n'], ['run.sh', '#!/bin/sh\n'], ['link', 'a.txt', '120000'], ['lib', LIBRARY, SUBMODULE],
    ['A', 'named like a kind of change\n'], [LIBRARY, 'named like a commit\n'], [`D\n${LIBRARY}\tM`, 'both\n'],
    [ONE_NAME, 'one\n'], [OTHER_NAME, 'other\n'],
  ] },
  { name: 'nothing', parents: ['start'] },
  { name: 'three kinds', parents: ['nothing'], files: [['a.txt', 'aa\n'], ['c.txt', 'c\n']], remove: ['b.txt'] },
  { name: 'like git output', parents: ['three kinds'], files: [['A', 'x\n'], [LIBRARY, 'x\n']], remove: [`D\n${LIBRARY}\tM`] },
  { name: 'back', parents: ['like git output'], files: [['b.txt', 'b\n']] },
  { name: 'renamed', parents: ['back'], files: [['moved/a.txt', 'aa\n']], remove: ['a.txt'] },
  { name: 'mode', parents: ['renamed'], files: [['run.sh', '#!/bin/sh\n', '100755']] },
  { name: 'same content again', parents: ['mode'], files: [['b.txt', 'b\n']] },
  { name: 'side', ref: 'refs/heads/side', parents: ['mode'], files: [['side.txt', 'side\n'], ['c.txt', 'cc\n']] },
  { name: 'kind of file', parents: ['same content again'], files: [['link', 'a.txt']] },
  { name: 'other submodule', parents: ['kind of file'], files: [['lib', 'ab'.repeat(20), SUBMODULE]] },
  { name: 'file for a submodule', parents: ['other submodule'], files: [['lib', 'a file\n']] },
  { name: 'submodule removed', parents: ['file for a submodule'], remove: ['lib'] },
  { name: 'directory for a file', parents: ['submodule removed'], files: [['b.txt/inside.txt', 'b\n']] },
  { name: 'one of two alike', parents: ['directory for a file'], files: [[ONE_NAME, 'longer\n']] },
  { name: 'both alike', parents: ['one of two alike'], files: [[ONE_NAME, '1\n'], [OTHER_NAME, '2\n']] },
  { name: 'other removed', parents: ['both alike'], remove: [OTHER_NAME] },
  { name: 'merge', parents: ['other removed', 'side'], files: [['side.txt', 'side\n'], ['c.txt', 'solved\n']] },
  { name: 'merge of nothing', parents: ['merge', 'side'] },
  { name: 'merge into the side', ref: 'refs/heads/side', parents: ['side', 'merge'], files: [['moved/a.txt', 'aaa\n']] },
  { name: 'other root', ref: 'refs/heads/other', files: [['other.txt', 'o\n'], ['c.txt', 'of its own\n']] },
  { name: 'third root', ref: 'refs/heads/third' },
  { name: 'roots merged', parents: ['merge of nothing', 'other root', 'third root'], files: [['other.txt', 'o\n']] },
  { name: 'last', parents: ['roots merged'], files: [['b.txt/inside.txt', 'bb\n']] },
];

const SUBMODULES = [
  { name: 'start', files: [['a.txt', 'a\n']] },
  { name: 'submodule', parents: ['start'], files: [
    ['.gitmodules', '[submodule "lib"]\n\tpath = lib\n\turl = ../lib\n\tignore = all\n'], ['lib', LIBRARY, SUBMODULE],
  ] },
  { name: 'moved on', parents: ['submodule'], files: [['lib', 'ab'.repeat(20), SUBMODULE]] },
  { name: 'gone', parents: ['moved on'], remove: ['lib'] },
  { name: 'last', parents: ['gone'], files: [['a.txt', 'aa\n'], ['lib', LIBRARY, SUBMODULE]] },
];

const shown = (path) => Buffer.from(path, 'latin1').toString('utf8');

/** Path, with one character per byte -> mode, kind and id. */
async function treeOf(dir, sha) {
  const output = await git({ gitDir: join(dir, '.git'), cwd: dir }, ['ls-tree', '-r', '-z', '--full-tree', sha]);
  return new Map(output.toString('latin1').split('\0').filter(Boolean).map((record) => [record.slice(record.indexOf('\t') + 1), record.split('\t')[0]]));
}

function difference(before, after) {
  const paths = [...new Set([...before.keys(), ...after.keys()])];
  return {
    added: paths.filter((path) => !before.has(path)),
    changed: paths.filter((path) => before.has(path) && after.has(path) && before.get(path) !== after.get(path)),
    removed: paths.filter((path) => !after.has(path)),
  };
}

const parentsIn = (dir) => new Map(gitIn(dir, ['log', '--all', '--format=%H %P']).split('\n').filter(Boolean)
  .map((line) => line.split(' ')).map(([sha, ...parents]) => [sha, parents.filter(Boolean)]));

/** The answer with names in place of numbers: commit -> { parents, added, changed, removed }, names sorted. */
function named({ paths, commits }) {
  return new Map(commits.map(({ sha, parents, ...files }) => [sha, {
    parents, ...Object.fromEntries(Object.entries(files).map(([kind, numbers]) => [kind, numbers.map((number) => paths[number]).sort()])),
  }]));
}

/** Compares the whole answer with git: the commits of the list of versions, each with its files. */
async function check(server, dir) {
  const answer = await getJson(server, '/history');
  assert.deepEqual(Object.keys(answer).sort(), ['commits', 'paths']);
  assert.deepEqual(answer.commits.map(({ sha }) => sha), shasOf(await getJson(server, '/versions')));
  const parents = parentsIn(dir);
  assert.equal(answer.commits.length, parents.size);
  const trees = new Map(await Promise.all([...parents.keys()].map(async (sha) => [sha, await treeOf(dir, sha)])));
  const result = named(answer);
  for (const commit of answer.commits) {
    const { sha } = commit;
    assert.deepEqual(Object.keys(commit).sort(), ['added', 'changed', 'parents', 'removed', 'sha']);
    const numbers = KINDS.flatMap((kind) => commit[kind]);
    assert.equal(new Set(numbers).size, numbers.length, 'no file twice in one commit');
    const [first] = parents.get(sha);
    const expected = difference(first ? trees.get(first) : new Map(), trees.get(sha));
    assert.deepEqual(result.get(sha), {
      parents: parents.get(sha),
      ...Object.fromEntries(KINDS.map((kind) => [kind, expected[kind].map(shown).sort()])),
    }, gitIn(dir, ['log', '-1', '--format=%h %s', sha]));
  }
  const files = new Set([...trees.values()].flatMap((tree) => [...tree.keys()]));
  const used = new Set(answer.commits.flatMap((commit) => KINDS.flatMap((kind) => commit[kind])));
  assert.equal(used.size, files.size, 'every file has one number');
  return result;
}

async function serveHistory(t, { history = HISTORY, makeClone = (source) => source, settings = {} } = {}) {
  const dir = tempDir(t);
  const source = join(dir, 'source');
  const commits = makeHistory(source, history);
  const target = makeClone(source, join(dir, 'clone'));
  for (const [name, value] of Object.entries(settings)) gitIn(target, ['config', name, value]);
  return { source, target, commits, server: await startServer(t, { repos: [{ name: 'demo', path: target }] }) };
}

function cloneShallow(source, target) {
  gitIn(source, ['clone', '--quiet', '--no-checkout', '--no-single-branch', '--depth=3', `file://${source}`, target]);
  return target;
}

// Mostly waiting for git, so the tests run side by side.
describe('changes of files', { concurrency: 4 }, () => {
  test('every commit has the files that differ from its first parent: merges, several roots, moves, submodules', async (t) => {
    const { source, commits, server } = await serveHistory(t);
    const result = await check(server, source);
    assert.equal(result.size, HISTORY.length);
    const of = (name) => {
      const { parents, ...files } = result.get(commits[name]);
      return Object.fromEntries(Object.entries(files).filter(([, paths]) => paths.length));
    };
    const alike = shown(ONE_NAME.toString('latin1'));
    assert.equal(of('start').added.length, 10);
    assert.deepEqual(of('start').added.filter((path) => path === alike), [alike, alike]);
    assert.deepEqual(of('nothing'), {});
    assert.deepEqual(of('three kinds'), { added: ['c.txt'], changed: ['a.txt'], removed: ['b.txt'] });
    assert.deepEqual(of('like git output'), { changed: [LIBRARY, 'A'], removed: [`D\n${LIBRARY}\tM`] });
    assert.deepEqual(of('back'), { added: ['b.txt'] }, 'a file that comes back is added once more');
    assert.deepEqual(of('renamed'), { added: ['moved/a.txt'], removed: ['a.txt'] });
    assert.deepEqual(of('mode'), { changed: ['run.sh'] });
    assert.deepEqual(of('same content again'), {});
    assert.deepEqual(of('kind of file'), { changed: ['link'] });
    for (const name of ['other submodule', 'file for a submodule']) assert.deepEqual(of(name), { changed: ['lib'] }, name);
    assert.deepEqual(of('submodule removed'), { removed: ['lib'] });
    assert.deepEqual(of('directory for a file'), { added: ['b.txt/inside.txt'], removed: ['b.txt'] });
    assert.deepEqual(of('one of two alike'), { changed: [alike] });
    assert.deepEqual(of('both alike'), { changed: [alike, alike] });
    assert.deepEqual(of('merge'), { added: ['side.txt'], changed: ['c.txt'] }, 'all that it brought to the first parent');
    assert.deepEqual(of('merge of nothing'), {});
    assert.deepEqual(result.get(commits.merge).parents, [commits['other removed'], commits.side]);
    assert.deepEqual(of('other root'), { added: ['c.txt', 'other.txt'] });
    assert.deepEqual(of('third root'), {});
    assert.equal(result.get(commits['roots merged']).parents.length, 3);
  });

  test('two files shown under one name keep a number each', async (t) => {
    const { commits, server } = await serveHistory(t);
    const { paths, commits: list } = await getJson(server, '/history');
    const of = (name) => list.find(({ sha }) => sha === commits[name]);
    const [one] = of('one of two alike').changed;
    const [other] = of('other removed').removed;
    assert.notEqual(one, other);
    assert.equal(paths[one], paths[other]);
    assert.deepEqual(of('both alike').changed.toSorted(), [one, other].toSorted());
    assert.ok([one, other].every((number) => of('start').added.includes(number)));
  });

  test('odd names, big files and a branch named like an option', async (t) => {
    const { source, server } = await setUp(t);
    await check(server, source);
  });

  test('settings of the clone do not change what is read', async (t) => {
    const { source, server } = await serveHistory(t, { settings: {
      'diff.renames': 'copies', 'diff.ignoreSubmodules': 'all', 'diff.submodule': 'log', 'diff.relative': 'true', 'diff.noprefix': 'true',
      'diff.external': 'false', 'diff.orderFile': '/nonexistent', 'core.abbrev': '7', 'core.quotePath': 'false',
      'log.showRoot': 'false', 'log.diffMerges': 'off',
    } });
    await check(server, source);
  });

  test('a submodule counts also when its settings say that it is to be ignored', async (t) => {
    const { source, commits, server } = await serveHistory(t, { history: SUBMODULES });
    writeFileSync(join(source, '.gitmodules'), SUBMODULES[1].files[0][1]);
    const result = await check(server, source);
    assert.deepEqual(result.get(commits.submodule).added, ['.gitmodules', 'lib']);
    assert.deepEqual(result.get(commits['moved on']).changed, ['lib']);
    assert.deepEqual(result.get(commits.gone).removed, ['lib']);
  });

  test('a repository without versions, and one more version at a time', async (t) => {
    const dir = join(tempDir(t), 'new');
    gitIn(tempDir(t), ['init', '--quiet', '--initial-branch=main', dir]);
    const server = await startServer(t, { repos: [{ name: 'demo', path: dir }] });
    assert.deepEqual(await getJson(server, '/history'), { paths: [], commits: [] });
    const empty = gitIn(dir, ['-c', 'user.name=Ada', '-c', 'user.email=someone@example.com', 'commit-tree', '-m', 'Nothing yet',
      gitIn(dir, ['hash-object', '-t', 'tree', '-w', '--stdin'], '')]);
    gitIn(dir, ['update-ref', 'refs/heads/main', empty]);
    assert.deepEqual(await getJson(server, '/history'), { paths: [], commits: [{ sha: empty, parents: [], ...NOTHING }] });
    const first = addCommit(dir, { files: [['a.txt', 'a\n']] });
    assert.deepEqual(await getJson(server, '/history'), { paths: ['a.txt'], commits: [
      { sha: first, parents: [empty], ...NOTHING, added: [0] }, { sha: empty, parents: [], ...NOTHING },
    ] });
    gitIn(dir, ['update-ref', 'refs/heads/main', empty]);
    assert.deepEqual((await getJson(server, '/history')).commits.map(({ sha }) => sha), [empty], 'a version that is gone is not listed');
  });

  test('a shallow clone: all files of the oldest version it has are new there', async (t) => {
    const { source, target, commits, server } = await serveHistory(t, { makeClone: cloneShallow });
    const before = await check(server, target);
    assert.ok(before.size < HISTORY.length && !before.has(commits.start));
    const oldest = [...before].filter(([, { parents }]) => !parents.length);
    assert.ok(oldest.some(([sha, { added }]) => added.length === gitIn(target, ['ls-tree', '-r', '--name-only', sha]).split('\n').length && added.length > 5));

    const added = addCommit(source, { files: [['new.txt', 'new\n']], remove: ['c.txt'] });
    await refresh(server);
    assert.deepEqual((await check(server, target)).get(added), { parents: [commits.last], added: ['new.txt'], changed: [], removed: ['c.txt'] });
  });

  test('a shallow clone that got the rest of its history from elsewhere, with the same branches', async (t) => {
    const { target, commits, server } = await serveHistory(t, { makeClone: cloneShallow });
    const before = await check(server, target);
    gitIn(target, ['fetch', '--quiet', '--unshallow']);
    const after = await check(server, target);
    assert.equal(after.size, HISTORY.length);
    const [boundary] = [...before].find(([sha, { parents, added }]) => !parents.length && added.length && after.get(sha).parents.length);
    assert.ok(after.get(boundary).added.length < before.get(boundary).added.length, 'what was the oldest version has a parent now');
    assert.deepEqual(after.get(commits['three kinds']).changed, ['a.txt']);
  });

  test('a clone without file contents: the same answer, and nothing is fetched for it', async (t) => {
    const { source, target, remote, server } = await setUp(t, { partial: true });
    const missing = missingBlobs(target);
    const answer = await check(server, target);
    assert.equal(remote.connections(), 0);
    assert.deepEqual(missingBlobs(target), missing);
    const full = await startServer(t, { repos: [{ name: 'demo', path: source }] });
    assert.deepEqual(await check(full, source), answer);
    renameSync(source, `${source}-away`);
    assert.deepEqual(await check(server, target), answer, 'the remote is not needed');
    assert.deepEqual(server.logs, []);
  });

  test('a clone without file contents: submodules are read without their settings', async (t) => {
    const { target, server } = await serveHistory(t, {
      history: SUBMODULES,
      makeClone: (from, to) => clone(from, to, { partial: true }),
    });
    const missing = missingBlobs(target);
    assert.ok(missing.includes(gitIn(target, ['rev-parse', 'origin/main:.gitmodules'])));
    await check(server, target);
    assert.deepEqual(missingBlobs(target), missing, 'nothing was fetched');
    assert.deepEqual(server.logs, []);
  });

  test('a bare repository and a linked worktree', async (t) => {
    const { source, server } = await serveHistory(t);
    const answer = await getJson(server, '/history');
    const dir = tempDir(t);
    gitIn(source, ['clone', '--quiet', '--mirror', `file://${source}`, join(dir, 'bare.git')]);
    gitIn(source, ['worktree', 'add', '--quiet', '--no-checkout', join(dir, 'linked'), 'side']);
    for (const path of ['bare.git', 'linked']) {
      const other = await startServer(t, { repos: [{ name: 'demo', path: join(dir, path) }] });
      assert.deepEqual(named(await getJson(other, '/history')), named(answer), path);
    }
  });

  test('a refresh brings new commits, and takes away those whose branch is gone or was rewritten', async (t) => {
    const { source, target, commits, server, start } = await setUp(t);
    const before = await check(server, target);
    const added = addCommit(source, { files: [['new.txt', 'new\n'], ['CHANGES.md', 'v3\n']], remove: ['README.md'] });
    gitIn(source, ['update-ref', 'refs/heads/open/work', commits.third]);
    const rewritten = addCommit(source, { ref: 'refs/heads/open/work', files: [['open/one.txt', 'rewritten\n']] });
    gitIn(source, ['update-ref', '-d', 'refs/heads/--upload-pack=pwned']);
    assert.ok(!(await check(server, target)).has(added), 'not before the refresh');
    await refresh(server);

    const after = await check(server, target);
    assert.deepEqual(after.get(added), { parents: [commits.last], added: ['new.txt'], changed: ['CHANGES.md'], removed: ['README.md'] });
    assert.deepEqual(after.get(rewritten).added, ['open/one.txt']);
    for (const name of ['open1', 'open2', 'option']) assert.ok(before.has(commits[name]) && !after.has(commits[name]), name);
    assert.deepEqual(await check(await start(), target), after, 'the same after a restart');
  });

  test('questions asked at the same time, with others, get the same answer', async (t) => {
    const { source, server } = await serveHistory(t);
    const asked = Array.from({ length: 5 }, () => [getJson(server, '/history'), getJson(server, '/versions'), getJson(server, '/sizes')]);
    const [one, ...others] = await Promise.all(asked.map(([history]) => history));
    await Promise.all(asked.flat());
    for (const other of others) assert.deepEqual(other, one);
    await check(server, source);
  });

  test('without a session, for an unknown repository and at other addresses there is no history', async (t) => {
    const dir = join(tempDir(t), 'repo');
    const { first, last } = makeRepo(dir);
    const server = await startServer(t, { repos: [{ name: 'demo', path: dir }] });
    const refused = async (status, code, response) => {
      const { status: actual, json } = await response;
      assert.deepEqual([actual, json.error?.code, json.commits, json.paths], [status, code, undefined, undefined]);
    };
    await refused(401, 'unauthorized', send(server.port, { path: `${DEMO}/history` }));
    await refused(401, 'unauthorized', send(server.port, { path: `${DEMO}/history`, headers: { cookie: `${server.cookie}x` } }));
    await refused(404, 'not_found', server.get('/api/repos/other/history'));
    await refused(404, 'not_found', server.get(`${DEMO}/history/${last}`));
    await refused(404, 'not_found', server.get(`${DEMO}/history/`));
    await refused(404, 'not_found', server.post(`${DEMO}/history`));
    await refused(404, 'not_found', server.get(`${DEMO}/compare/${first}/${last}`)); // was there once
  });
});

test('a file keeps its number from one part of the history to the next', () => {
  const numbers = new Map();
  const [one, two, three] = ['1', '2', '3'].map((digit) => digit.repeat(40));
  const read = (...fields) => readFileChanges(Buffer.from(fields.map((field) => `${field}\0`).join(''), 'latin1'), numbers);
  const changes = new Map([
    ...read(three, 'M', 'b', 'T', 'caf\xe9'),
    ...read(one, 'A', 'a', 'A', 'b', 'A', 'caf\xc3\xa9', 'A', 'caf\xe9'),
    ...read(),
  ]);
  assert.deepEqual(changes.get(two), undefined, 'git says nothing about a commit without changes');
  changes.set(two, NOTHING);
  assert.deepEqual(describeChanges(new Map([[three, [two, one]], [two, [one]], [one, []]]), changes, numbers), {
    paths: ['b', 'caf\uFFFD', 'a', 'café'],
    commits: [
      { sha: three, parents: [two, one], ...NOTHING, changed: [0, 1] },
      { sha: two, parents: [one], ...NOTHING },
      { sha: one, parents: [], ...NOTHING, added: [2, 0, 3, 1] },
    ],
  });
});
