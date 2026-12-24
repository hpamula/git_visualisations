// Two groups of versions as one list, and the bars of a file: pure functions.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareGroups, sideColors } from '../../public/compare.mjs';
import { barsOf } from '../../public/scale.mjs';
import { comparePaths, createRandom } from '../support/mock-server.mjs';

// A side from { path: 'id size' }; a size of ? is unknown.
const side = (group, files) => ({ group, files: Object.entries(files).map(([path, text]) => {
  const [id, size] = text.split(' ');
  return { path, id, size: size === '?' ? null : Number(size) };
}) });

test('two groups become the sum of their paths, and contents decide what is the same', () => {
  const files = compareGroups([
    side(1, { 'same.txt': 'x 5', 'changed.txt': 'c1 7', 'gone.txt': 'g 9', 'moved/old.txt': 'm 4', 'unknown.bin': 'u ?' }),
    side(2, { 'same.txt': 'x 5', 'changed.txt': 'c2 7', 'new.txt': 'n 1', 'moved/new.txt': 'm 4', 'unknown.bin': 'u ?' }),
  ]);
  assert.deepEqual(files.map(({ path, status, twin }) => [path, status, twin]), [
    ['changed.txt', 'changed', null],
    ['gone.txt', 'removed', null],
    ['new.txt', 'added', null],
    ['same.txt', 'same', null],
    ['unknown.bin', 'same', null],
    ['moved/new.txt', 'added', 'moved/old.txt'],
    ['moved/old.txt', 'removed', 'moved/new.txt'],
  ]);
  assert.deepEqual(files[0].copies, [{ side: 0, group: 1, id: 'c1', size: 7 }, { side: 1, group: 2, id: 'c2', size: 7 }]);
  assert.deepEqual(files[1].copies, [{ side: 0, group: 1, id: 'g', size: 9 }]);
});

test('groups of many repositories: every copy counts', () => {
  const files = compareGroups([
    side(1, { 'all.txt': 'a 1', 'two.txt': 'b 2', 'one.txt': 'c 3', 'inside.txt': 'd 4', 'twice.txt': 'e 5' }),
    side(1, { 'all.txt': 'a 1', 'inside.txt': 'd 4', 'empty.txt': 'zero 0' }),
    side(2, { 'all.txt': 'a 1', 'two.txt': 'b 2', 'copy.txt': 'e 5', 'nothing.txt': 'zero 0' }),
    side(2, { 'all.txt': 'a 1', 'two.txt': 'other 2', 'again.txt': 'e 5' }),
  ]);
  const byPath = new Map(files.map((file) => [file.path, file]));
  const look = (path) => [byPath.get(path).status, byPath.get(path).copies.map((copy) => copy.side), byPath.get(path).twin];
  assert.deepEqual(look('all.txt'), ['same', [0, 1, 2, 3], null]);
  assert.deepEqual(look('two.txt'), ['changed', [0, 2, 3], null], 'one copy that differs is enough');
  assert.deepEqual(look('one.txt'), ['removed', [0], null]);
  assert.deepEqual(look('inside.txt'), ['removed', [0, 1], null], 'the same within a group is still only there');
  assert.deepEqual(look('twice.txt'), ['removed', [0], 'copy.txt'], 'the first file with these contents');
  assert.deepEqual(look('again.txt'), ['added', [3], 'twice.txt']);
  assert.deepEqual([look('empty.txt')[2], look('nothing.txt')[2]], [null, null], 'empty files say nothing about each other');
  assert.deepEqual(compareGroups([side(1, {}), side(2, {})]), []);
});

test('random groups: each file once, in the order of the server, with the status of its copies', () => {
  const random = createRandom(3);
  const names = ['B', 'a', 'Z10', 'z9', 'ł', '.x', 'a/b', 'a/B/c', 'a.b/c', 'd/a', 'd/e/f', 'a/ a', 'b-c', 'b_c'];
  for (let round = 0; round < 300; round += 1) {
    const sides = Array.from({ length: 2 + Math.floor(random() * 4) }, (_, index) => side(index === 0 ? 1 : index === 1 ? 2 : random() < 0.5 ? 1 : 2,
      Object.fromEntries(names.filter(() => random() < 0.6).map((path) => [path, `${Math.floor(random() * 6)} 3`]))))
      .sort((one, other) => one.group - other.group);
    const files = compareGroups(sides);
    assert.deepEqual(files.map(({ path }) => path), names.filter((path) => sides.some((one) => one.files.some((file) => file.path === path))).sort(comparePaths));
    for (const { path, status, copies, twin } of files) {
      const own = sides.flatMap(({ group, files: all }, index) => all.filter((file) => file.path === path).map(({ id }) => ({ side: index, group, id, size: 3 })));
      assert.deepEqual(copies, own);
      const groups = new Set(own.map(({ group }) => group));
      const contents = new Set(own.map(({ id }) => id));
      assert.equal(status, groups.size === 2 ? (contents.size === 1 ? 'same' : 'changed') : groups.has(1) ? 'removed' : 'added');
      const others = groups.size === 2 ? [] : sides.filter(({ group }) => !groups.has(group)).flatMap((one) => one.files);
      if (twin === null) assert.ok(!others.some(({ id }) => contents.has(id)));
      else assert.ok(others.some((file) => file.path === twin && contents.has(file.id)));
    }
  }
});

test('colours: the first of each group has its own, the others follow the palette of extensions', () => {
  const colors = (...groups) => sideColors(groups.map((group) => ({ group })));
  assert.deepEqual(colors(1, 2), ['removed', 'added']);
  assert.deepEqual(colors(1, 1, 1, 2, 2), ['removed', 'accent', 'ext2', 'added', 'ext3']);
  assert.deepEqual(colors(1, 2, 2, 2, 2, 2, 2, 2), ['removed', 'added', 'accent', 'ext2', 'ext3', 'ext4', 'ext5', 'accent'], 'and begin again');
});

const copy = (index, group, size) => ({ side: index, group, size });
const colors = ['red', 'blue', 'green', 'pink'];

test('the bars of a file in one version', () => {
  assert.deepEqual(barsOf({ size: 10 }, { color: 'ext5' }), [{ at: 0, span: 1, color: 'ext5', size: 10 }]);
  assert.deepEqual(barsOf({ size: 10 }, { color: 'ext5', rateOf: () => 0.25 }),
    [{ at: 0, span: 1, color: 'ext5', size: 10 }, { at: 1, span: 1, color: 'ext5', rate: 0.25 }]);
  assert.deepEqual(barsOf({ size: null }, { color: 'muted' }), [{ at: 0, span: 1, color: 'muted', size: null }]);
});

test('the bars of a file in a comparison: a slot for each group', () => {
  const bars = (status, copies, rateOf) => barsOf({ status, copies }, { colors, rateOf });
  assert.deepEqual(bars('changed', [copy(0, 1, 5), copy(2, 2, 8)]), [{ at: 0, span: 1, color: 'red', size: 5 }, { at: 1, span: 1, color: 'green', size: 8 }]);
  assert.deepEqual(bars('removed', [copy(0, 1, 5)]), [{ at: 0, span: 1, color: 'red', size: 5 }]);
  assert.deepEqual(bars('added', [copy(2, 2, 5)]), [{ at: 1, span: 1, color: 'green', size: 5 }], 'the slot of group 1 stays empty');
  assert.deepEqual(bars('same', [copy(0, 1, 5), copy(2, 2, 5)]), [{ at: 0, span: 2, color: 'muted', size: 5 }], 'one bar in the place of two');
  // The copies of one group share its slot.
  assert.deepEqual(bars('changed', [copy(0, 1, 5), copy(2, 2, 8), copy(3, 2, 9)]), [
    { at: 0, span: 1, color: 'red', size: 5 }, { at: 1, span: 0.5, color: 'green', size: 8 }, { at: 1.5, span: 0.5, color: 'pink', size: 9 },
  ]);
});

test('the bars of rates come below, one for every copy, also when the file is the same everywhere', () => {
  const rates = [0.5, 0, 1, 0.25];
  const bars = (status, copies) => barsOf({ status, copies }, { colors, rateOf: (file, { side: index }) => rates[index] });
  assert.deepEqual(bars('same', [copy(0, 1, 5), copy(2, 2, 5)]), [
    { at: 0, span: 2, color: 'muted', size: 5 }, { at: 2, span: 1, color: 'red', rate: 0.5 }, { at: 3, span: 1, color: 'green', rate: 1 },
  ]);
  assert.deepEqual(bars('added', [copy(2, 2, 5), copy(3, 2, 6)]), [
    { at: 1, span: 0.5, color: 'green', size: 5 }, { at: 1.5, span: 0.5, color: 'pink', size: 6 },
    { at: 3, span: 0.5, color: 'green', rate: 1 }, { at: 3.5, span: 0.5, color: 'pink', rate: 0.25 },
  ]);
  // Whatever the groups are, bars never lie over each other or outside the row.
  for (const [older, newer] of [[1, 1], [2, 1], [1, 3], [3, 2], [0, 4], [4, 0]]) {
    const copies = [...Array(older).fill(1), ...Array(newer).fill(2)].map((group, index) => copy(index % 4, group, 5));
    const places = bars('changed', copies).map(({ at, span }) => [at, at + span]).sort(([a], [b]) => a - b);
    assert.equal(places.length, 2 * (older + newer));
    places.forEach(([from, to], index) => assert.ok(to <= 4 + 1e-9 && from >= (places[index - 1]?.[1] ?? 0) - 1e-9));
  }
});
