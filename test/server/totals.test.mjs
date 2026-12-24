// How the sizes of whole versions follow from what git says each commit changed.
import assert from 'node:assert/strict';
import { constants } from 'node:buffer';
import { test } from 'node:test';
import { readChanges, settle, totalSizes } from '../../src/totals.mjs';

const FILE = '100644';
const SUBMODULE = '160000';
const NONE = '0'.repeat(40);
const oid = (letter) => letter.repeat(40);
const commit = (n) => String(n).padStart(40, 'c');

/** Differences as `git diff-tree --raw` writes them: [old id, new id, old mode, new mode] for each file. */
const output = (...commits) => Buffer.from(commits.map(([sha, ...files]) => [
  sha, ...files.map(([before, after, oldMode = before === NONE ? '000000' : FILE, newMode = after === NONE ? '000000' : FILE]) => (
    `:${oldMode} ${newMode} ${before} ${after} M\tname with spaces and ${commit(1)}`)),
].join('\n') + '\n').join(''));

const [A, B, C] = ['a', 'b', 'd'].map(oid);
const SIZES = new Map([[A, 10], [B, 200], [C, 0]]);

function countAll(differences, firstParents, sizes) {
  const changes = readChanges(differences);
  for (const change of changes.values()) settle(change, sizes);
  return totalSizes(firstParents, changes);
}
const totals = (differences, firstParents, sizes = SIZES) => Object.fromEntries(countAll(differences, new Map(firstParents), sizes));

test('a version has the size of its first parent and what the commit changed', () => {
  assert.deepEqual(totals(
    output([commit(3), [A, NONE], [NONE, C]], [commit(2), [A, B]], [commit(1), [NONE, A], [NONE, A], [NONE, B]]),
    [[commit(3), commit(2)], [commit(2), commit(1)], [commit(1), undefined]],
  ), { [commit(1)]: 220, [commit(2)]: 410, [commit(3)]: 400 });
});

test('a commit that git says nothing about changed nothing', () => {
  assert.deepEqual(totals(output([commit(1), [NONE, B]]), [[commit(3), commit(2)], [commit(2), commit(1)], [commit(1), undefined]]),
    { [commit(1)]: 200, [commit(2)]: 200, [commit(3)]: 200 });
  assert.deepEqual(totals(Buffer.from(''), [[commit(1), undefined]]), { [commit(1)]: 0 });
  assert.deepEqual(totals(Buffer.from(''), []), {});
});

test('branches and separate histories are counted on their own', () => {
  assert.deepEqual(totals(
    output([commit(5), [NONE, A]], [commit(4), [NONE, B]], [commit(3), [B, A]], [commit(2), [NONE, A]], [commit(1), [NONE, B]]),
    [[commit(5), commit(4)], [commit(4), undefined], [commit(3), commit(1)], [commit(2), commit(1)], [commit(1), undefined]],
  ), { [commit(1)]: 200, [commit(2)]: 210, [commit(3)]: 10, [commit(4)]: 200, [commit(5)]: 210 });
});

test('a submodule has no size, and its id is not an unknown file', () => {
  const inside = oid('e');
  assert.deepEqual(totals(output(
    [commit(3), [inside, A, SUBMODULE, FILE]],
    [commit(2), [inside, oid('f'), SUBMODULE, SUBMODULE]],
    [commit(1), [NONE, B], [NONE, inside, '000000', SUBMODULE]],
  ), [[commit(3), commit(2)], [commit(2), commit(1)], [commit(1), undefined]]),
  { [commit(1)]: 200, [commit(2)]: 200, [commit(3)]: 210 });
});

test('a version is unknown for as long as it has a file of unknown size', () => {
  const unknown = oid('e');
  assert.deepEqual(totals(output(
    [commit(6), [unknown, A]],
    [commit(5), [NONE, A]],
    [commit(4), [unknown, NONE]],
    [commit(3), [B, unknown], [NONE, A]],
    [commit(2), [NONE, unknown]],
    [commit(1), [NONE, B]],
  ), [6, 5, 4, 3, 2].map((n) => [commit(n), commit(n - 1)]).concat([[commit(1), undefined]])),
  // Two files are unknown in the third version, so one of them is left in the next two.
  { [commit(1)]: 200, [commit(2)]: null, [commit(3)]: null, [commit(4)]: null, [commit(5)]: null, [commit(6)]: 30 });
});

test('an empty file is known, and so is a version with nothing but such files', () => {
  assert.deepEqual(totals(output([commit(1), [NONE, C]]), [[commit(1), undefined]]), { [commit(1)]: 0 });
});

test('a linear history of 100 000 commits is handled', (t) => {
  const count = 100_000;
  const commits = Array.from({ length: count }, (_, i) => commit(count - i));
  const start = performance.now();
  const result = countAll(output(...commits.map((sha) => [sha, [NONE, A]])), new Map(commits.map((sha, i) => [sha, commits[i + 1]])), SIZES);
  t.diagnostic(`${Math.round(performance.now() - start)} ms`);
  assert.equal(result.size, count);
  assert.equal(result.get(commits[0]), count * 10);
});

test('sizes that become known later are counted then, each of them once', () => {
  const late = oid('e');
  const changes = readChanges(output([commit(2), [late, NONE], [NONE, B]], [commit(1), [NONE, A], [NONE, late]]));
  const firstParents = new Map([[commit(2), commit(1)], [commit(1), undefined]]);
  const known = new Map(SIZES);
  const count = () => {
    for (const change of changes.values()) settle(change, known);
    return Object.fromEntries(totalSizes(firstParents, changes));
  };
  assert.deepEqual(count(), { [commit(1)]: null, [commit(2)]: 210 });
  known.set(late, 7);
  for (let i = 0; i < 2; i += 1) assert.deepEqual(count(), { [commit(1)]: 17, [commit(2)]: 210 });
});

test('output that does not fit into one string', () => {
  // The zeros between two lines stand for a path; the system gives such memory for free.
  const [before, after] = [output([commit(1), [NONE, A]]), output([commit(2), [NONE, B]])];
  const long = Buffer.alloc(constants.MAX_STRING_LENGTH + 1000);
  before.copy(long, 0, 0, before.length - 1);
  long.write('\n', long.length - after.length - 1);
  after.copy(long, long.length - after.length);
  assert.throws(() => long.toString('latin1'), { code: 'ERR_STRING_TOO_LONG' });
  assert.deepEqual(totals(long, [[commit(2), commit(1)], [commit(1), undefined]]), { [commit(1)]: 10, [commit(2)]: 210 });
});
