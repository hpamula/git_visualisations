// The order of files: by directories, or the largest first. Only the order may differ between the two.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  openGarden, openGardenComparison, pickOption, pointAtNothing, rowPlace, setUp, together, versions, waitForFiles,
} from './browser.mjs';

const shared = setUp();

// Every row by the name of its file: the indent, the bar with its parts, and in the other view the name.
const measure = async (page) => new Map(JSON.parse(await page.evaluate(() => {
  const list = document.querySelector('.files');
  const { left } = list.getBoundingClientRect();
  const groups = [...list.children];
  groups.forEach((group) => group.style.setProperty('content-visibility', 'visible'));
  const rows = [...list.querySelectorAll('.file')].map((row) => {
    const { top, height } = row.getBoundingClientRect();
    const name = row.querySelector('.name');
    return [name ? [...name.querySelectorAll('.directory, .base')].map((part) => part.textContent).join('')
      : row.ariaLabel.replace(/^[+−~] /, '').replace(/, [^,]*(, identyczny)?$/, ''), {
      height,
      text: name?.textContent,
      nameLeft: name && name.getBoundingClientRect().left - left,
      parts: [...row.querySelectorAll('.part')].map((part) => {
        const box = part.getBoundingClientRect();
        return [box.left - left, box.width, box.top - top, box.height, getComputedStyle(part).backgroundColor];
      }),
    }];
  });
  groups.forEach((group) => group.style.removeProperty('content-visibility'));
  return JSON.stringify(rows);
})));

const pathsOf = (rows) => [...rows.keys()];
const pointedText = (page) => page.locator('.pointed > :first-child').textContent();
const chosenOrder = (page) => page.locator('[aria-label=kolejność] [aria-pressed=true]').allInnerTexts();

// The expected order, worked out by hand: `sizeOf` gives null when the size is unknown.
const largestFirst = (files, sizeOf) => files.map((file, index) => ({ path: file.path, index, size: sizeOf(file) ?? -1 }))
  .sort((a, b) => b.size - a.size || a.index - b.index).map(({ path }) => path);
const inComparison = ({ status, fromSize, toSize }) => {
  const sizes = [...(status === 'added' ? [] : [fromSize]), ...(status === 'removed' ? [] : [toSize])];
  return sizes.includes(null) ? null : Math.max(...sizes);
};

together('order of files', () => {
  for (const view of ['bars', 'names']) {
    test(`the largest first: only the order changes, not the indents or lengths: ${view}`, async (t) => {
      const { mock, page, problems } = await shared.open(t, { view });
      const repo = mock.repos.get('landscape');
      await waitForFiles(page, repo.find(repo.head).subject);
      const { files } = repo.files(repo.head);
      assert.deepEqual(await chosenOrder(page), ['foldery']);
      for (const scale of ['log₂', 'liniowa']) {
        await pickOption(page, scale);
        const before = await measure(page);
        assert.deepEqual(pathsOf(before), files.map(({ path }) => path));
        assert.ok(new Set([...before.values()].map(({ parts, nameLeft }) => nameLeft ?? parts[0][0])).size > 5, 'many depths');
        await pickOption(page, 'największe');
        assert.deepEqual(await chosenOrder(page), ['największe']);
        const after = await measure(page);
        assert.deepEqual(pathsOf(after), largestFirst(files, ({ size }) => size));
        for (const [path, row] of after) assert.deepEqual(row, before.get(path), path);
        await pickOption(page, 'foldery');
        assert.deepEqual(await measure(page), before, 'and back');
      }
      assert.deepEqual(problems, []);
    });

    test(`a comparison goes by the greater of two sizes, unknown ones last: ${view}`, async (t) => {
      const { page, files, problems } = await openGardenComparison(shared, t, { view });
      const shownAs = new Map(files.map(({ path }) => [path, path.replace('\n', '↵').replace('\u0007', '<U+0007>')
        .replace('\u202E', '<U+202E>').replace(/ +$/, (spaces) => '␣'.repeat(spaces.length))]));
      const before = await measure(page);
      assert.deepEqual(pathsOf(before), [...shownAs.values()]);
      await pickOption(page, 'największe');
      const expected = largestFirst(files, inComparison);
      // Among them: one that shrank, one that is gone, an unchanged one and an unknown one.
      assert.deepEqual([expected[0], expected[2], expected.at(-1)], ['zebra/last.txt', 'shrinks.txt', 'not-downloaded.bin']);
      const after = await measure(page);
      assert.deepEqual(pathsOf(after), expected.map((path) => shownAs.get(path)));
      for (const [path, row] of after) assert.deepEqual(row, before.get(path), path);

      await pickOption(page, 'różnice');
      const different = files.filter(({ status }) => status !== 'same');
      assert.deepEqual(pathsOf(await measure(page)), largestFirst(different, inComparison).map((path) => shownAs.get(path)));
      assert.deepEqual(problems, []);
    });
  }

  test('the order is remembered, also in another version and repository', async (t) => {
    const { mock, page, problems } = await shared.open(t, { address: '#repo=garden' });
    await waitForFiles(page, 'Hostile');
    await pickOption(page, 'największe');
    const isSorted = async (id, sha) => assert.deepEqual(pathsOf(await measure(page)),
      largestFirst(mock.repos.get(id).files(sha).files, ({ size }) => size));
    await versions(page).nth(3).click();
    await waitForFiles(page, 'Start');
    await isSorted('garden', mock.repos.get('garden').commits[0].sha);
    await page.reload();
    await waitForFiles(page, 'Start');
    assert.deepEqual(await chosenOrder(page), ['największe']);
    await isSorted('garden', mock.repos.get('garden').commits[0].sha);
    await page.locator('.repos').getByText('landscape').click();
    await page.locator('.file').nth(100).waitFor();
    await isSorted('landscape', mock.repos.get('landscape').head);

    await page.evaluate(() => localStorage.setItem('git-visualisations.order', 'toString'));
    await page.reload();
    await waitForFiles(page, /./);
    assert.deepEqual(await chosenOrder(page), ['foldery'], 'a damaged choice');
    assert.deepEqual(problems, []);
  });

  test('a new order starts from its top, and pointing, keys and picked files go by it', async (t) => {
    const { page, files, problems } = await openGarden(shared, t, { address: '#repo=garden' });
    const sorted = largestFirst(files, ({ size }) => size);
    const pick = async (index) => {
      const { x, y } = await rowPlace(page, index);
      await page.mouse.click(x + 300, y);
    };
    const lines = () => page.locator('.selection textarea').inputValue();
    await pick(files.findIndex(({ path }) => path === 'README.md'));
    await pickOption(page, 'największe');
    assert.equal(await lines(), 'README.md  1000 B');
    const rows = await page.locator('.file.picked').evaluateAll((all) => all.map((row) => row.ariaLabel));
    assert.deepEqual(rows, ['README.md, 1000 B']);

    await pick(0);
    assert.equal(await lines(), 'zebra/last.txt  16.0 KB\nREADME.md  1000 B', 'in the order of the list');
    await pointAtNothing(page);
    await page.locator('.files').focus();
    for (const path of sorted.slice(0, 3)) {
      await page.keyboard.press('ArrowDown');
      if (!path.includes('very-long')) assert.ok((await pointedText(page)).startsWith(`${path}  `), path);
    }
    await page.keyboard.press('End');
    assert.equal(await pointedText(page), 'not-downloaded.bin  brak treści');
    assert.deepEqual(problems, []);
  });

  test('a new order shows its beginning and points at nothing', async (t) => {
    const { page } = await shared.open(t, { prepare: (server) => { server.failRefresh = true; } });
    await waitForFiles(page, /./);
    const list = page.locator('.files');
    for (const order of ['największe', 'foldery']) {
      await list.focus();
      await page.keyboard.press('End');
      assert.ok(await list.evaluate((element) => element.scrollTop) > 1000);
      await pickOption(page, order);
      assert.equal(await list.evaluate((element) => element.scrollTop), 0);
      assert.equal(await pointedText(page), '');
      assert.equal(await page.locator('#pointed').count(), 0);
    }
  });

  test('a refresh keeps the order and the place in the list', async (t) => {
    const { mock, page } = await shared.open(t);
    await waitForFiles(page, /./);
    await page.locator('.refresh span').filter({ hasText: /^stan z/ }).waitFor();
    await pickOption(page, 'największe');
    await page.locator('.files').evaluate((list) => { list.scrollTop = 3000; });
    mock.repos.get('landscape').commitUpstream('A giant', { 'giant.bin': 64 * 1024 ** 2 });
    await page.getByText('odśwież', { exact: true }).click();
    await waitForFiles(page, 'A giant');
    assert.equal(await page.locator('.file').first().getAttribute('aria-label'), 'giant.bin, 64.0 MB');
    assert.equal(await page.locator('.files').evaluate((list) => list.scrollTop), 3000);
  });
});
