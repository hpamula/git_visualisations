import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { describeHistory } from '../../src/history.mjs';
import { compareTrees, parseTree, sortByPath } from '../../src/tree.mjs';

const TIME_LIMIT_MS = 2000; // generous: it guards against quadratic and exponential walks

/** Commits from lines like 'child: parent parent', newest first. */
const graph = (...lines) => lines.map((line) => {
  const [sha, parents] = line.split(':');
  return { sha, parents: parents.split(' ').filter(Boolean), time: 0, author: 'Ada Example', subject: sha };
});

/** Refs from {'heads/main': 'sha'}; 'a -> b' as the name makes a symbolic one. */
const refList = (refs) => Object.entries(refs).map(([key, commit]) => {
  const [name, target] = key.split(' -> ');
  return { name: `refs/${name}`, symref: target ? `refs/${target}` : '', commit };
});

const headAt = (branch, commit) => ({ symref: `refs/heads/${branch}`, commit });

/** {sha: branch} for the commits outside the default branch. */
const outside = ({ versions }) => Object.fromEntries(versions.filter((v) => v.branch !== null).map((v) => [v.sha, v.branch]));

/** {sha: branches} for the commits that branches point at. */
const tips = ({ versions }) => Object.fromEntries(versions.filter((v) => v.branches.length).map((v) => [v.sha, v.branches]));

function timed(t, run) {
  const start = performance.now();
  const result = run();
  const time = performance.now() - start;
  t.diagnostic(`${time.toFixed(0)} ms`);
  assert.ok(time < TIME_LIMIT_MS, `took ${time.toFixed(0)} ms`);
  return result;
}

describe('branches of versions', () => {
  test('each of several stacked branches is credited only with its own commits', () => {
    const commits = graph('c2:c1', 'c1:b2', 'b2:b1', 'm2:m1', 'b1:a1', 'a1:m1', 'm1:');
    // The names are in the opposite order to the stack, so the order of refs cannot decide.
    const history = describeHistory(commits, refList({ 'heads/a-top': 'c2', 'heads/b-middle': 'b2', 'heads/main': 'm2', 'heads/z-bottom': 'a1' }), headAt('main', 'm2'));
    assert.equal(history.defaultSha, 'm2');
    assert.equal(history.defaultBranch, 'main');
    assert.deepEqual(history.versions.map((v) => v.sha), commits.map((c) => c.sha));
    assert.deepEqual(outside(history), { c2: 'a-top', c1: 'a-top', b2: 'b-middle', b1: 'b-middle', a1: 'z-bottom' });
  });

  test('commits of a merged branch belong to the default branch', () => {
    const history = describeHistory(graph('m3:m2 f1', 'm2:m1', 'f1:m1', 'm1:'), refList({ 'heads/feature': 'f1', 'heads/main': 'm3' }), headAt('main', 'm3'));
    assert.deepEqual(outside(history), {});
    assert.deepEqual(tips(history), { m3: ['main'], f1: ['feature'] });
  });

  test('commits reachable only from a tag are listed without a branch', () => {
    const history = describeHistory(graph('t1:m1', 'm1:'), refList({ 'heads/main': 'm1', 'tags/v1': 't1', 'tags/v1-again': 't1' }), headAt('main', 'm1'));
    assert.deepEqual(outside(history), {});
    assert.deepEqual(history.versions.map((v) => v.tags), [['v1', 'v1-again'], []]);
  });

  test('a local branch that lags behind origin is not shown separately', () => {
    const history = describeHistory(graph('m3:m2', 'm2:m1', 'm1:'), refList({
      'heads/main': 'm1', 'remotes/origin/HEAD -> remotes/origin/main': 'm3', 'remotes/origin/main': 'm3',
    }), null);
    assert.equal(history.defaultSha, 'm3');
    assert.equal(history.defaultBranch, 'main');
    assert.deepEqual(tips(history), { m3: ['main'] });
    assert.deepEqual(outside(history), {});
  });

  test('a local branch that diverged from origin is shown and told apart', () => {
    const history = describeHistory(graph('l2:l1', 'm3:m2', 'l1:m1', 'm2:m1', 'm1:'), refList({
      'heads/main': 'l2', 'remotes/origin/HEAD -> remotes/origin/main': 'm3', 'remotes/origin/main': 'm3',
    }), null);
    assert.equal(history.defaultSha, 'm3');
    assert.equal(history.defaultBranch, 'main');
    assert.deepEqual(tips(history), { l2: ['main (local)'], m3: ['main'] });
    assert.deepEqual(outside(history), { l2: 'main (local)', l1: 'main (local)' });
  });

  test('a local branch ahead of origin keeps its unpushed commits visible', () => {
    const history = describeHistory(graph('w2:w1', 'w1:m1', 'm1:'), refList({
      'heads/work': 'w2', 'remotes/origin/HEAD -> remotes/origin/main': 'm1', 'remotes/origin/main': 'm1', 'remotes/origin/work': 'w1',
    }), null);
    assert.deepEqual(outside(history), { w2: 'work (local)', w1: 'work' });
  });

  test('branches of another remote carry its name', () => {
    const history = describeHistory(graph('f1:m1', 'm1:'), refList({
      'remotes/fork/main': 'f1', 'remotes/origin/HEAD -> remotes/origin/main': 'm1', 'remotes/origin/main': 'm1',
    }), null);
    assert.deepEqual(outside(history), { f1: 'fork/main' });
  });

  test('criss-cross merges are divided between the default branch and the other one', () => {
    const history = describeHistory(
      graph('s3:s2', 'm3:m2', 's2:s1 m1', 'm2:m1 s1', 's1:base', 'm1:base', 'base:'),
      refList({ 'heads/main': 'm3', 'heads/side': 's3' }),
      headAt('main', 'm3'),
    );
    assert.deepEqual(outside(history), { s3: 'side', s2: 'side' });
  });

  test('unrelated histories are both listed', () => {
    const history = describeHistory(graph('p1:', 'm1:'), refList({ 'heads/main': 'm1', 'heads/pages': 'p1' }), headAt('main', 'm1'));
    assert.deepEqual(outside(history), { p1: 'pages' });
  });

  test('a repository without commits has an empty list', () => {
    const history = describeHistory([], [], headAt('main', null));
    assert.deepEqual(history.versions, []);
    assert.equal(history.defaultSha, null);
  });

  test('a long ladder of criss-cross merges is walked once', (t) => {
    const lines = ['m0:', 's0:'];
    for (let i = 1; i <= 5000; i++) lines.push(`m${i}:m${i - 1} s${i - 1}`, `s${i}:s${i - 1} m${i - 1}`);
    lines.push('local:m0');
    const history = timed(t, () => describeHistory(graph(...lines.reverse()), refList({
      'heads/main': 'local', 'heads/side': 'm0', 'remotes/origin/HEAD -> remotes/origin/main': 'm5000', 'remotes/origin/main': 'm5000', 'remotes/origin/side': 's5000',
    }), null));
    assert.deepEqual(outside(history), { local: 'main (local)', s5000: 'side' });
    assert.deepEqual(tips(history), { local: ['main (local)'], s5000: ['side'], m5000: ['main'] });
  });

  test('tens of thousands of tags and branches on one commit are handled', (t) => {
    const refs = refList(Object.fromEntries(Array.from({ length: 50_000 }, (_, i) => [`${i % 2 ? 'tags' : 'heads'}/n${i}`, 'c1'])));
    const history = timed(t, () => describeHistory(graph('c1:'), refs, headAt('n0', 'c1')));
    assert.equal(history.versions[0].tags.length, 25_000);
    assert.equal(history.versions[0].branches.length, 25_000);
  });

  test('a linear history of 100 000 commits is handled', (t) => {
    const count = 100_000;
    const commits = graph(...Array.from({ length: count }, (_, i) => `c${count - i}:${i < count - 1 ? `c${count - i - 1}` : ''}`));
    // The default branch ends half way; the local copy of `long` lags behind by everything.
    const history = timed(t, () => describeHistory(commits, refList({
      'heads/long': 'c1', 'remotes/origin/HEAD -> remotes/origin/main': 'c50000', 'remotes/origin/long': 'c100000', 'remotes/origin/main': 'c50000',
    }), null));
    assert.equal(history.versions.length, count);
    assert.deepEqual(tips(history), { c100000: ['long'], c50000: ['main'] });
    assert.ok(history.versions.every((v, i) => v.branch === (i < count / 2 ? 'long' : null)));
  });
});

describe('order of files', () => {
  /** Checks the order from two different starting orders. */
  const assertOrder = (paths) => {
    const files = paths.map((path) => ({ path, key: Buffer.from(path).toString('latin1') }));
    for (const shuffled of [files.toReversed(), files.toSorted((a, b) => (a.key < b.key ? -1 : 1))]) {
      assert.deepEqual(sortByPath(shuffled).map((file) => file.path), paths);
    }
  };

  test('in every directory its files come first, then its subdirectories', () => {
    assertOrder(['z.txt', 'a/z.txt', 'a/b/z.txt', 'a/b/c/z.txt', 'a/c/a.txt', 'b/a.txt']);
  });

  test('names with a common prefix do not mix a directory with its neighbours', () => {
    assertOrder(['app-old', 'app.mjs', 'app/z.mjs', 'app/sub/a.mjs', 'app-old.d/a.mjs', 'app.d/a.mjs', 'apple/a.mjs']);
  });

  test('case matters only between names that are otherwise the same', () => {
    assertOrder(['alpha', 'Beta', 'gamma', 'Zeta', 'docs/a', 'docs/B', 'docs/c', 'Lib/a', 'src/a']);
    const files = ['readme', 'README', 'Readme', 'readme2'].map((path) => ({ path, key: path }));
    const order = sortByPath(files).map((file) => file.path);
    assert.deepEqual(sortByPath(files.toReversed()).map((file) => file.path), order);
    assert.equal(order.at(-1), 'readme2');
  });

  test('directories differing only by case stay separate', () => {
    const files = ['Src/a', 'src/a', 'Src/b', 'src/b'].map((path) => ({ path, key: path }));
    const directories = sortByPath(files).map((file) => file.path.split('/')[0]);
    assert.equal(directories[0], directories[1]);
    assert.equal(directories[2], directories[3]);
  });

  test('accented letters stand next to the plain ones, not after z', () => {
    assertOrder(['cel', 'ćma', 'dom', 'lew', 'łza', 'mak', 'zebra', 'żuk']);
  });

  test('digits come before letters and are compared one by one', () => {
    assertOrder(['1', '10', '2', 'a', 'a1', 'a10', 'a2', 'ab']);
  });

  test('names that decode to the same text have a fixed order and are all kept', () => {
    const record = (byte, oid) => Buffer.concat([Buffer.from(`100644 blob ${oid.repeat(40)}\tcaf`), Buffer.from([byte, 0])]);
    const oids = (...records) => sortByPath(parseTree(Buffer.concat(records))).map((file) => file.oid[0]);
    const [first, second] = [record(0xe8, 'a'), record(0xe9, 'b')];
    assert.deepEqual(oids(first, second), ['a', 'b']);
    assert.deepEqual(oids(second, first), ['a', 'b']);
  });

  test('a file replaced by a directory of the same name is one removed and one added file', () => {
    const file = (path) => ({ path, key: path, oid: path, mode: '100644' });
    assert.deepEqual(compareTrees([file('lib'), file('z')], [file('lib/a'), file('z')], () => 1), [
      { path: 'lib', status: 'removed', fromSize: 1, toSize: null },
      { path: 'z', status: 'same', fromSize: 1, toSize: 1 },
      { path: 'lib/a', status: 'added', fromSize: null, toSize: 1 },
    ]);
  });
});
