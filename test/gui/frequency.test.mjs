// The order by how often files change, with a second bar for that: a frame below the bar of the size.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  colorOf, comparison, headerHeight, openGarden, openGardenComparison, pickOption, pointAtNothing, readPixels, rowPlace, SCALES, setUp, together,
  versions, waitForFiles,
} from './browser.mjs';

const shared = setUp();
const EPSILON = 0.04; // px: the browser keeps lengths in 1/64 px
const GUTTER = 16;
const often = 'często zmieniane';

// In how many commits up to this one each file existed, and in how many of those it was changed; for a history
// without merges, from its beginning.
function countsOf(repo, sha) {
  const differences = repo.differences();
  const line = [];
  for (let index = repo.commits.findIndex((commit) => commit.sha === sha); index >= 0;) {
    line.unshift(differences[index]);
    const { parent } = repo.commits[index];
    index = repo.commits.findIndex((commit) => commit.sha === parent);
  }
  const present = new Set();
  const counts = new Map();
  for (const difference of line) {
    for (const { path, before, after } of difference) {
      if (!counts.has(path)) counts.set(path, { changed: 0, existed: 0 });
      if (after) present.add(path);
      else present.delete(path);
      if (before && after) counts.get(path).changed += 1;
    }
    for (const path of present) counts.get(path).existed += 1;
  }
  return counts;
}

const share = ({ changed, existed }) => changed / existed;
const percent = (count) => `${Number((share(count) * 100).toFixed(1))}%`;
const inWords = (count) => `zmieniany w ${percent(count)} commitów (${count.changed} z ${count.existed})`;

// The files in the expected order: equal ones stay in the order of directories.
const oftenFirst = (files, rateOf) => files.map((file, index) => ({ file, index, rate: rateOf(file) }))
  .sort((a, b) => b.rate - a.rate || a.index - b.index).map(({ file }) => file);

const measure = async (page) => JSON.parse(await page.evaluate(() => {
  const list = document.querySelector('.files');
  const { left } = list.getBoundingClientRect();
  const groups = [...list.children];
  groups.forEach((group) => group.style.setProperty('content-visibility', 'visible'));
  const rows = [...list.querySelectorAll('.file')].map((row) => {
    const { top, height } = row.getBoundingClientRect();
    return {
      name: row.querySelector('.name')?.textContent ?? row.ariaLabel,
      facts: [...row.querySelectorAll('.fact')].map((fact) => [fact.textContent, fact.getBoundingClientRect().top - top]),
      height,
      parts: [...row.querySelectorAll('.part')].map((part) => {
        const box = part.getBoundingClientRect();
        const [, role, kind = 'size'] = part.className.split(' ');
        return { kind, role, left: box.left - left, width: box.width, top: box.top - top, height: box.height };
      }),
    };
  });
  groups.forEach((group) => group.style.removeProperty('content-visibility'));
  return JSON.stringify({ width: list.clientWidth, rows });
}));

function near(actual, expected, message) {
  assert.ok(Math.abs(actual - expected) <= EPSILON, `${message}: ${actual} instead of ${expected}`);
}

const chosenOrder = (page) => page.locator('[aria-label=kolejność] [aria-pressed=true]').innerText();
const pointedText = (page) => page.locator('.pointed > :first-child').textContent();

together('often changed files', () => {
  for (const [view, slot, gap] of [['bars', 6, 1], ['names', 24, 4]]) {
    test(`one version: sorted by the share of commits, which is a second bar: ${view}`, async (t) => {
      const { mock, page, problems } = await shared.open(t, { view });
      const repo = mock.repos.get('landscape');
      await waitForFiles(page, repo.find(repo.head).subject);
      const { files } = repo.files(repo.head);
      const counts = countsOf(repo, repo.head);
      const sorted = oftenFirst(files, ({ path }) => share(counts.get(path)));
      assert.ok(new Set(sorted.map(({ path }) => share(counts.get(path)))).size > 10);
      assert.notDeepEqual(sorted, files);
      const start = ({ path }) => GUTTER + (view === 'bars' ? (path.split('/').length - 1) * 16 : 0);
      const before = await measure(page);

      for (const scale of ['log₂', 'liniowa']) {
        await pickOption(page, scale);
        await pickOption(page, often);
        assert.equal(await chosenOrder(page), often);
        const { width, rows } = await measure(page);
        assert.equal(rows.length, files.length);
        const max = Math.max(...files.map(({ size }) => size));
        const unit = (valueOf) => Math.min(...files.filter((file) => valueOf(file)).map((file) => (width - start(file)) / valueOf(file)));
        const values = [(file) => SCALES[scale](file.size, max), (file) => share(counts.get(file.path))]; // rates have no other scale
        const units = values.map(unit);
        rows.forEach((row, index) => {
          const file = sorted[index];
          const count = counts.get(file.path);
          assert.equal(row.name, view === 'bars' ? row.name : file.path);
          assert.ok(row.name.startsWith(file.path), `${row.name}: ${file.path} was expected`);
          assert.equal(row.height, 2 * slot + (view === 'bars' ? 2 : 0));
          assert.deepEqual(row.facts, view === 'bars' ? [] : [[inWords(count), slot + 1]]);
          assert.deepEqual(row.parts.map(({ kind, role, top, height }) => [kind, role, top, height]), [
            ['size', colorOf(file.path), 0, slot - gap], ['rate', colorOf(file.path), slot, slot - gap], // the same height, one below the other
          ]);
          row.parts.forEach((part, i) => {
            assert.equal(part.left, start(file));
            near(part.width, units[i] * values[i](file), `${file.path}: ${part.kind}`);
          });
        });
        for (const i of [0, 1]) near(Math.max(...rows.map(({ parts }) => parts[i].left + parts[i].width)), width, 'the furthest one ends at the edge');
        await pickOption(page, 'foldery');
      }
      await pickOption(page, 'log₂');
      assert.deepEqual(await measure(page), before, 'nothing is left of the second bar');
      assert.deepEqual(problems, []);
    });

    test(`a comparison: the rate in each version, also of files that are the same: ${view}`, async (t) => {
      const { mock, page, files, problems } = await openGardenComparison(shared, t, { view });
      const repo = mock.repos.get('garden');
      const [older, newer] = [repo.commits[0].sha, repo.head].map((sha) => countsOf(repo, sha));
      await pickOption(page, often);
      await pointAtNothing(page);
      const rates = ({ path, status }) => [status === 'added' ? null : older.get(path), status === 'removed' ? null : newer.get(path)];
      const sorted = oftenFirst(files, (file) => Math.max(...rates(file).filter(Boolean).map(share)));
      assert.deepEqual(sorted.slice(0, 4).map(({ path }) => path), ['grows.txt', 'rewritten.txt', 'shrinks.txt', files[0].path]);
      const { width, rows } = await measure(page);
      rows.forEach((row, index) => {
        const file = sorted[index];
        const [before, after] = rates(file);
        assert.equal(row.height, 4 * slot + (view === 'bars' ? 2 : 0));
        const sizes = file.status === 'same' ? [['size', 'muted', 0, 2 * slot - gap]] : [
          ...(before ? [['size', 'removed', 0, slot - gap]] : []),
          ...(after && file.toSize !== null ? [['size', 'added', slot, slot - gap]] : []),
        ];
        assert.deepEqual(row.parts.map(({ kind, role, top, height }) => [kind, role, top, height]), [
          ...sizes,
          ...(before ? [['rate', 'removed', 2 * slot, slot - gap]] : []),
          ...(after ? [['rate', 'added', 3 * slot, slot - gap]] : []),
        ], file.path);
        if (view === 'names') {
          assert.deepEqual(row.facts.slice(1), [...(before ? [[inWords(before), 2 * slot + 1]] : []), ...(after ? [[inWords(after), 3 * slot + 1]] : [])]);
          const drawn = row.parts.filter(({ kind }) => kind === 'rate');
          [before, after].filter(Boolean).forEach((count, i) => near(drawn[i].width, (share(count) / (1 / 3)) * (width - GUTTER), file.path));
        }
      });
      assert.deepEqual(problems, []);
    });
  }

  test('the second bar is only an outline of the same height', async (t) => {
    const { page } = await openGarden(shared, t);
    await pickOption(page, often);
    await pointAtNothing(page);
    const { x, y } = await page.locator('.files').boundingBox();
    const { width, pixels } = await readPixels(page, { x: x + GUTTER, y, width: 60, height: 14 }); // grows.txt
    const row = (line) => [...pixels.subarray(line * width, line * width + 60)];
    const [colour, bg] = [0x4da3ff, 0];
    for (const line of [0, 1, 2, 3, 4, 6, 10]) assert.deepEqual(row(line), Array(60).fill(colour), `line ${line}`);
    for (const line of [7, 8, 9]) assert.deepEqual(row(line), [colour, ...Array(59).fill(bg)], `line ${line}`);
    for (const line of [5, 11, 12, 13]) assert.deepEqual(row(line), Array(60).fill(bg), `line ${line}`);
    const end = await page.locator('.file').first().locator('.rate').evaluate((part) => part.getBoundingClientRect().right);
    const wall = await readPixels(page, { x: Math.round(end) - 2, y: y + 8, width: 2, height: 1 });
    assert.deepEqual([...wall.pixels], [bg, colour], 'with a wall at its end');
  });

  test('the rate stands next to the size of a file that is pointed at, and the header keeps its height', async (t) => {
    const { mock, page, files, problems } = await openGarden(shared, t);
    await pickOption(page, often);
    const counts = countsOf(mock.repos.get('garden'), mock.repos.get('garden').head);
    const sorted = oftenFirst(files, ({ path }) => share(counts.get(path)));
    const height = await headerHeight(page);
    for (const [index, { path }] of sorted.entries()) {
      const { x, y } = await rowPlace(page, index);
      await page.mouse.move(x + 300, y);
      assert.ok((await pointedText(page)).endsWith(`  ${inWords(counts.get(path))}`), path);
      assert.equal(await headerHeight(page), height);
    }
    const index = sorted.findIndex(({ path }) => path === 'grows.txt');
    await page.mouse.move((await rowPlace(page, index)).x + 300, (await rowPlace(page, index)).y);
    assert.equal(await pointedText(page), 'grows.txt  4.0 KB  zmieniany w 33.3% commitów (1 z 3)', 'the commit on the side is not in this version');
    // In another order there is nothing about it.
    await pickOption(page, 'największe');
    await page.locator('.files').focus();
    await page.keyboard.press('ArrowDown');
    assert.equal(await pointedText(page), 'zebra/last.txt  16.0 KB');
    // The same in a comparison, for both versions.
    await versions(page).nth(3).locator('.check').click();
    await waitForFiles(page, '→');
    await pickOption(page, often);
    await page.locator('.files').focus();
    await page.keyboard.press('ArrowDown');
    assert.equal(await pointedText(page), '~grows.txt  1.0 KB → 4.0 KB  zmieniany w 0% → 33.3% commitów (0 z 1 → 1 z 3)');
    assert.deepEqual(problems, []);
  });

  test('merges do not count, and each version has a history of its own', async (t) => {
    const { mock, page, problems } = await openGarden(shared, t, {
      prepare: (server) => {
        server.failRefresh = true;
        const garden = server.repos.get('garden');
        const { head } = garden;
        const side = garden.commit('Beside', { 'README.md': 1100 }, { branch: 'beside' });
        const main = garden.commit('Straight', { 'empty.txt': 10 });
        garden.commit('Hostile no more, merged', { 'README.md': 1100 }, { merged: side, contents: { 'README.md': `of README.md in ${side}` } });
        assert.deepEqual([garden.find(side).parent, garden.find(main).parent], [head, head]);
      },
    });
    const { files } = mock.repos.get('garden').files(mock.repos.get('garden').head);
    await pickOption(page, often);
    const textOf = async (path) => {
      await pickOption(page, 'nazwy');
      const text = await page.locator('.file').filter({ has: page.locator('.base', { hasText: path }) }).locator('.fact').innerText();
      await pickOption(page, 'paski');
      return text;
    };
    assert.equal(files.length, 15);
    assert.equal(await textOf('README.md'), 'zmieniany w 20% commitów (1 z 5)', 'five commits without the merge');
    assert.equal(await textOf('empty.txt'), 'zmieniany w 20% commitów (1 z 5)');
    await versions(page).nth(2).click();
    await waitForFiles(page, 'Beside');
    assert.equal(await textOf('README.md'), 'zmieniany w 25% commitów (1 z 4)');
    assert.equal(await textOf('empty.txt'), 'zmieniany w 0% commitów (0 z 4)');
    assert.deepEqual(problems, []);
  });

  test('a history that comes late or not at all does not hold up the files', async (t) => {
    const { mock, page, problems } = await shared.open(t, {
      address: '#repo=garden',
      prepare: (server) => {
        server.failRefresh = true;
        server.fail('/history', 500, 'internal');
      },
    });
    await waitForFiles(page, 'Hostile');
    const names = async () => (await page.locator('.file').evaluateAll((rows) => rows.map((row) => row.ariaLabel.replace(/, [^,]*$/, ''))));
    const plain = await names();
    await pickOption(page, often);
    assert.equal(await chosenOrder(page), often);
    assert.deepEqual(await names(), plain, 'the order of directories');
    assert.equal(await page.locator('.rate').count(), 0);
    await page.locator('.files').focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    assert.equal(await pointedText(page), 'empty.txt  0 B');

    mock.fail('/history');
    mock.delay('/history', 400);
    await page.reload();
    await waitForFiles(page, 'Hostile');
    assert.equal(await chosenOrder(page), often, 'the choice is remembered');
    assert.equal(await page.locator('.rate').count(), 0);
    await page.locator('.rate').first().waitFor({ state: 'attached' });
    assert.equal((await names())[0], 'grows.txt', 'sorted as soon as the history is there');
    assert.deepEqual(problems, []);
  });

  test('new commits bring a new history, others do not', async (t) => {
    const { mock, page } = await shared.open(t, { address: '#repo=garden' });
    await waitForFiles(page, 'Hostile');
    await page.locator('.refresh span').filter({ hasText: /^stan z/ }).waitFor();
    await pickOption(page, often);
    const asked = () => mock.requests.filter((request) => request.endsWith('/history')).length;
    assert.equal(asked(), 1);
    await versions(page).nth(2).click();
    await waitForFiles(page, 'Zmień');
    await versions(page).nth(0).click();
    await waitForFiles(page, 'Hostile');
    const again = page.waitForResponse('**/garden/versions');
    await page.getByText('odśwież', { exact: true }).click();
    await again;
    await page.waitForTimeout(100);
    assert.equal(asked(), 1);
    mock.repos.get('garden').commitUpstream('Water it', { 'README.md': 1200 });
    mock.repos.get('garden').commitUpstream('Water it again', { 'README.md': 1300 });
    await page.getByText('odśwież', { exact: true }).click();
    await waitForFiles(page, 'Water it again');
    await page.waitForFunction(() => document.querySelector('.file').ariaLabel.startsWith('README.md'));
    assert.equal(asked(), 2);
    await page.locator('.files').focus();
    await page.keyboard.press('ArrowDown');
    assert.equal(await pointedText(page), 'README.md  1.3 KB  zmieniany w 40% commitów (2 z 5)');
  });
});
