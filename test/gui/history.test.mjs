// Which commits changed which files, and how often: compared with counting again from whole trees.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHistory } from '../../public/history.mjs';
import { createRandom, startMock } from '../support/mock-server.mjs';

const PATHS = ['a.txt', 'b.txt', 'c/d.txt', 'c/e.txt', 'f/g/h.txt', 'i.txt', 'j.txt'];

// Made-up commits from the oldest: { sha, parents, tree: path -> contents }. There are branches, merges of two
// and three parents that also bring changes of their own, commits without changes and more than one beginning.
function randomCommits(random, count) {
  const chance = (share) => random() < share;
  const choose = (list) => list[Math.floor(random() * list.length)];
  const commits = [];
  for (let i = 0; i < count; i += 1) {
    const isRoot = !commits.length || chance(0.04);
    const nearby = commits.slice(-6);
    const parents = isRoot ? [] : [choose(nearby)];
    while (parents.length && parents.length < 3 && chance(parents.length === 1 ? 0.3 : 0.1)) {
      const other = choose(nearby);
      if (!parents.includes(other)) parents.push(other);
      else break;
    }
    const tree = new Map(parents[0]?.tree);
    for (const { tree: merged } of parents.slice(1)) {
      for (const path of PATHS) {
        if (chance(0.5)) continue;
        if (merged.has(path)) tree.set(path, merged.get(path));
        else tree.delete(path);
      }
    }
    for (const path of PATHS) {
      if (!chance(isRoot ? 0.5 : parents.length > 1 ? 0.05 : 0.2)) continue;
      if (tree.has(path) && chance(0.35)) tree.delete(path);
      else tree.set(path, `${i}`);
    }
    commits.push({ sha: `c${i}`, parents, tree });
  }
  return commits;
}

// The difference from the first parent, as the server tells it.
function differenceOf({ parents: [first], tree }) {
  const before = first?.tree ?? new Map();
  return {
    added: PATHS.filter((path) => !before.has(path) && tree.has(path)),
    changed: PATHS.filter((path) => before.has(path) && tree.has(path) && before.get(path) !== tree.get(path)),
    removed: PATHS.filter((path) => before.has(path) && !tree.has(path)),
  };
}

function answerOf(commits, paths) {
  const indexesOf = (list) => list.map((path) => paths.indexOf(path));
  return {
    paths,
    commits: commits.toReversed().map((commit) => {
      const { added, changed, removed } = differenceOf(commit);
      return {
        sha: commit.sha, parents: commit.parents.map(({ sha }) => sha),
        added: indexesOf(added), changed: indexesOf(changed), removed: indexesOf(removed),
      };
    }),
  };
}

// The commit itself and everything before it, on every side of every merge.
function past(commit, seen = new Set()) {
  if (!seen.has(commit)) {
    seen.add(commit);
    for (const parent of commit.parents) past(parent, seen);
  }
  return [...seen];
}

// Counted directly from the words of the definition: merges aside, the commits after which the file is there, and
// those of them that changed a file that had been there before.
function countsOf(commit, path) {
  const own = past(commit).filter(({ parents, tree }) => parents.length < 2 && tree.has(path));
  return { changed: own.filter((one) => differenceOf(one).changed.includes(path)).length, existed: own.length };
}

test('random histories with branches and merges: the same numbers as counted from whole trees', () => {
  let merges = 0;
  let changed = 0;
  for (let seed = 1; seed <= 60; seed += 1) {
    const commits = randomCommits(createRandom(seed), 45);
    const paths = seed % 2 ? PATHS : PATHS.toReversed();
    const history = createHistory(answerOf(commits, paths));
    merges += commits.filter(({ parents }) => parents.length > 1).length;
    for (const commit of commits) {
      for (const path of PATHS) {
        const expected = countsOf(commit, path);
        assert.deepEqual(history.counts(commit.sha, path), expected, `history ${seed}, ${commit.sha}, ${path}`);
        changed += expected.changed;
      }
      const { added, changed: others, removed } = differenceOf(commit);
      assert.deepEqual([...history.pathsOf(commit.sha)].sort(), [...added, ...others, ...removed].sort());
    }
    for (const list of [[PATHS[0]], [PATHS[2], PATHS[5]], PATHS, []]) {
      const expected = commits.filter((commit) => Object.values(differenceOf(commit)).flat().some((path) => list.includes(path)));
      assert.deepEqual([...history.commitsOf(list)].sort(), expected.map(({ sha }) => sha).sort());
    }
  }
  assert.ok(merges > 500 && changed > 5000, `${merges} merges, ${changed} changes`);
});

test('the numbers of a file that comes, changes, goes and comes back, worked out by hand', () => {
  const commit = (sha, parents, { added = [], changed = [], removed = [] }) => ({ sha, parents, added, changed, removed });
  const history = createHistory({
    paths: ['one', 'two'],
    commits: [
      commit('merge', ['back', 'side'], { changed: [0] }),
      commit('side', ['change'], { changed: [0] }),
      commit('back', ['gone'], { added: [0], changed: [1] }),
      commit('gone', ['change'], { removed: [0] }),
      commit('change', ['other'], { changed: [0] }),
      commit('other', ['start'], { added: [1] }),
      commit('start', [], { added: [0] }),
    ],
  });
  assert.deepEqual(history.counts('start', 'one'), { changed: 0, existed: 1 }, 'its first commit is not a change');
  assert.deepEqual(history.counts('other', 'one'), { changed: 0, existed: 2 });
  assert.deepEqual(history.counts('change', 'one'), { changed: 1, existed: 3 });
  assert.deepEqual(history.counts('gone', 'one'), { changed: 1, existed: 3 });
  assert.deepEqual(history.counts('back', 'one'), { changed: 1, existed: 4 });
  assert.deepEqual(history.counts('side', 'one'), { changed: 2, existed: 4 });
  assert.deepEqual(history.counts('merge', 'one'), { changed: 2, existed: 5 }, 'both sides, and not the merge itself');
  assert.deepEqual(history.counts('merge', 'two'), { changed: 1, existed: 5 });
  assert.deepEqual([...history.pathsOf('merge')], ['one'], 'a merge still changed files');
  assert.deepEqual([...history.commitsOf(['two'])].sort(), ['back', 'other']);
  for (const [sha, path] of [['merge', 'three'], ['unknown', 'one']]) assert.deepEqual(history.counts(sha, path), { changed: 0, existed: 0 });
  assert.equal(history.pathsOf('unknown').size, 0);
  assert.equal(history.commitsOf(['three']).size, 0);
});

test('a long history does not use up the stack', () => {
  const commits = Array.from({ length: 50_000 }, (_, i) => (
    { sha: `c${i}`, parents: i ? [`c${i - 1}`] : [], added: i ? [] : [0], changed: i % 2 ? [0] : [], removed: [] })).reverse();
  const start = performance.now();
  assert.deepEqual(createHistory({ paths: ['a'], commits }).counts('c49999', 'a'), { changed: 25_000, existed: 50_000 });
  assert.ok(performance.now() - start < 2000);
});

test('the mock server tells the history of its repositories as it lists their files', async (t) => {
  const mock = await startMock();
  t.after(mock.close);
  const repo = mock.repos.get('garden');
  const side = repo.commit('Beside', { 'README.md': 1100, 'side.txt': 5 }, { branch: 'beside' });
  repo.commit('Merge', { 'README.md': 1100, 'side.txt': 5 }, { merged: side, contents: { 'README.md': `of README.md in ${side}` } });
  repo.commit('The same again', { 'README.md': 1100, 'empty.txt': 0 }, { contents: { 'README.md': `of README.md in ${side}` } });
  const { paths, commits } = repo.history();
  assert.deepEqual(commits.map(({ sha }) => sha), repo.versions().versions.map(({ sha }) => sha));
  assert.equal(commits[1].parents[1], side);
  assert.deepEqual([commits[0].added, commits[0].changed, commits[0].removed], [[], [], []], 'nothing is different');
  for (const { sha, parents: [parent], added, changed, removed } of commits) {
    const [before, after] = [parent, sha].map((version) => new Map((version ? repo.files(version).files : []).map(({ path, id }) => [path, id])));
    const named = (indexes) => indexes.map((index) => paths[index]).sort();
    assert.deepEqual(named(added), [...after.keys()].filter((path) => !before.has(path)).sort());
    assert.deepEqual(named(removed), [...before.keys()].filter((path) => !after.has(path)).sort());
    assert.deepEqual(named(changed), [...after.keys()].filter((path) => before.has(path) && before.get(path) !== after.get(path)).sort());
  }
});
