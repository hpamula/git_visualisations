// Shift and arrows: in the list of files they pick a row of them, in the list of versions they compare its two ends.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  eventually, openGarden, openGardenComparison, openGroups, pickedLines, pickView, pointAtNothing, selectedShas, setUp, together, versions, waitForFiles,
} from './browser.mjs';

const shared = setUp();

const press = async (page, keys) => { for (const key of keys) await page.keyboard.press(key); };
const down = (n) => Array(n).fill('Shift+ArrowDown');
const up = (n) => Array(n).fill('Shift+ArrowUp');

// Indexes of picked rows, and of the one that is pointed at.
const state = (page) => page.locator('.files').evaluate((list) => {
  const rows = [...list.querySelectorAll('.file')];
  return { picked: rows.flatMap((row, index) => (row.classList.contains('picked') ? [index] : [])), at: rows.findIndex((row) => row.id === 'pointed') };
});
const lines = (page) => page.locator('.selection textarea').evaluate((field) => field.value.split('\n').filter(Boolean).length);

together('Shift and arrows in the list of files', () => {
  for (const view of ['bars', 'names']) test(`they pick all files on the way, and put back those that are left again: ${view}`, async (t) => {
    const { page, problems } = await openGarden(shared, t);
    await pickView(page, view);
    await page.locator('.file').nth(4).click();
    await press(page, down(2));
    assert.deepEqual(await state(page), { picked: [4, 5, 6], at: 6 });
    assert.equal(await lines(page), 3);
    await press(page, up(1));
    assert.deepEqual(await state(page), { picked: [4, 5], at: 5 });
    await press(page, up(3));
    assert.deepEqual(await state(page), { picked: [2, 3, 4], at: 2 }, 'also to the other side of the file where it began');
    await press(page, up(5));
    assert.deepEqual(await state(page), { picked: [0, 1, 2, 3, 4], at: 0 }, 'the end of the list');
    await press(page, down(1));
    assert.deepEqual(await state(page), { picked: [1, 2, 3, 4], at: 1 });
    await press(page, ['Escape']);
    assert.deepEqual((await state(page)).picked, []);
    assert.deepEqual(problems, []);
  });

  test('files picked before stay picked, also when they were on the way', async (t) => {
    const { page } = await openGarden(shared, t);
    for (const index of [5, 2]) await page.locator('.file').nth(index).click();
    await press(page, down(4));
    assert.deepEqual((await state(page)).picked, [2, 3, 4, 5, 6]);
    await press(page, up(4));
    assert.deepEqual((await state(page)).picked, [2, 5]);

    // An arrow alone only moves; the next one with Shift begins there.
    await press(page, [...Array(5).fill('ArrowDown'), ...down(1)]);
    assert.deepEqual(await state(page), { picked: [2, 5, 7, 8], at: 8 });
  });

  test('they begin at the file clicked last, wherever the pointer is now', async (t) => {
    const { page } = await openGarden(shared, t);
    await page.locator('.file').nth(3).click();
    await page.locator('.file').nth(7).hover();
    await press(page, down(1));
    assert.deepEqual(await state(page), { picked: [3, 4], at: 4 });
    await page.locator('.file').nth(6).click();
    await pointAtNothing(page);
    await press(page, down(1));
    assert.deepEqual(await state(page), { picked: [3, 4, 6, 7], at: 7 });
  });

  test('with Home and End, and without a file to begin at', async (t) => {
    const { page, files } = await openGarden(shared, t);
    const all = files.map((_, index) => index);
    await page.locator('.files').focus();
    await pointAtNothing(page);
    await page.locator('.file').nth(3).click();
    await press(page, ['Shift+End']);
    assert.deepEqual((await state(page)).picked, all.slice(3));
    await press(page, ['Shift+Home']);
    assert.deepEqual((await state(page)).picked, all.slice(0, 4));
    await page.locator('.file').nth(3).click(); // after keys, the place of the focus would stay when the pointer leaves
    await press(page, ['Escape']);
    await pointAtNothing(page);
    await press(page, down(2));
    assert.deepEqual((await state(page)).picked, [0, 1], 'the first arrow points at the top of what is seen');
  });

  test('by whole screens, and with Ctrl or Command back again', async (t) => {
    const { page } = await shared.open(t);
    await waitForFiles(page, '');
    const upTo = (end) => Array.from({ length: end + 1 }, (_, index) => index);
    await page.locator('.file').nth(0).click();
    await press(page, ['Shift+PageDown']);
    const { picked, at: screen } = await state(page);
    assert.ok(screen > 50, `${screen}`);
    assert.deepEqual(picked, upTo(screen));
    await press(page, ['Shift+PageDown', 'Shift+PageUp']);
    assert.deepEqual(await state(page), { picked: upTo(screen), at: screen });
    let last = screen;
    for (const key of ['Control', 'Meta']) { // the field with picked files makes the screen lower
      await press(page, [`${key}+Shift+PageUp`]);
      const { picked: left, at } = await state(page);
      assert.ok(at < last && (at === 0 || last - at > 50), `${key}: from ${last} to ${at}`);
      assert.deepEqual(left, upTo(at - 1));
      last = at;
    }
  });

  for (const view of ['bars', 'names']) test(`also while versions or groups are compared: ${view}`, async (t) => {
    for (const open of [openGardenComparison, openGroups]) {
      const { page, problems } = await open(shared, t, { view });
      await page.locator('.file').nth(1).click();
      await press(page, down(3));
      assert.deepEqual(await state(page), { picked: [1, 2, 3, 4], at: 4 });
      await press(page, ['Control+Shift+ArrowUp']);
      assert.deepEqual(await state(page), { picked: [1, 2], at: 3 });
      await press(page, ['Control+Shift+ArrowDown']);
      assert.deepEqual(await state(page), { picked: [1, 2, 3], at: 4 });
      assert.equal(await lines(page), 3);
      assert.deepEqual(problems, []);
    }
  });

  test('picked files have marks in the left half of the strip over the scrollbar', async (t) => {
    const { page } = await shared.open(t);
    await waitForFiles(page, '');
    await page.locator('.file').nth(9).click();
    await press(page, down(30));
    await pointAtNothing(page);
    const marks = await page.locator('.files').evaluate((list) => {
      const strip = list.parentElement.querySelector('.marks');
      const { left, top, height } = strip.getBoundingClientRect();
      const count = list.querySelectorAll('.file').length;
      const place = (index) => Math.round((index / count) * (height - 2));
      const picked = [...list.querySelectorAll('.file')].flatMap((row, index) => (row.classList.contains('picked') ? [place(index)] : []));
      const found = [...strip.children].map((mark) => mark.getBoundingClientRect());
      return {
        isLonger: list.scrollHeight > list.clientHeight,
        expected: [...new Set(picked)],
        found: found.map((mark) => Math.round(mark.top - top)),
        sizes: [...new Set(found.map((mark) => `${mark.left - left} ${mark.width}x${mark.height}`))],
      };
    });
    assert.ok(marks.isLonger);
    assert.deepEqual(marks.found, marks.expected);
    assert.deepEqual(marks.sizes, ['0 4x2']);
  });
});

together('Shift and arrows in the list of versions', () => {
  test('they compare the version where it began with the one that is reached, as one step of the history', async (t) => {
    const { page, mock, problems } = await openGarden(shared, t);
    const shas = await versions(page).evaluateAll((rows) => rows.map((row) => row.dataset.sha));
    await versions(page).nth(1).click();
    await waitForFiles(page, mock.repos.get('garden').find(shas[1]).subject);
    const steps = await page.evaluate(() => history.length);
    await press(page, down(2));
    await eventually(async () => (await selectedShas(page)).toSorted(), [shas[1], shas[3]].toSorted());
    await waitForFiles(page, '→');
    await press(page, up(2));
    assert.deepEqual(await selectedShas(page), [shas[1]]);
    await press(page, up(1));
    assert.deepEqual((await selectedShas(page)).toSorted(), [shas[0], shas[1]].toSorted());
    assert.equal(await page.evaluate(() => history.length), steps + 1);
    await page.goBack();
    await eventually(() => selectedShas(page), [shas[1]]);

    // An arrow alone only moves.
    await press(page, ['ArrowDown', 'Enter', 'ArrowDown']);
    assert.equal((await selectedShas(page)).length, 1);
    assert.deepEqual(problems, []);
  });

  test('while groups are compared, they show one version after another', async (t) => {
    const { page, mock, problems } = await openGroups(shared, t);
    const shas = mock.repos.get('garden').versions().versions.map(({ sha }) => sha);
    const steps = await page.evaluate(() => history.length);
    await versions(page).nth(0).focus();
    for (const [key, index] of [['Shift+ArrowDown', 1], ['Shift+ArrowDown', 2], ['Shift+End', 3], ['Shift+ArrowUp', 2]]) {
      await press(page, [key]);
      assert.deepEqual(await selectedShas(page), [shas[index]], key);
      await waitForFiles(page, 'porównanie grup repo');
    }
    assert.ok((await page.evaluate(() => location.hash)).endsWith(`&g1=garden@${shas[2]}&g2=meadow`));
    assert.equal(await page.evaluate(() => history.length), steps + 1, 'one step back for the whole way');
    assert.equal(await pickedLines(page), null, 'no files are picked');
    assert.deepEqual(problems, []);
  });
});
