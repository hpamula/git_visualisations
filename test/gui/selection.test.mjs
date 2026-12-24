// Files picked by clicking: their marks, and the field below the list with a line for each, to be copied. Clicks and keys add
// them, with Ctrl they take them away.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HOSTILE } from '../support/mock-server.mjs';
import {
  checkSquares, GUTTER, headerHeight, nextFrame, openGarden, openGardenComparison, pickedLines as lines, pickOption, pickView, pointAtNothing, readPixels,
  repaint, roleOf, rowPlace, setUp, title, together, versions, waitForFiles,
} from './browser.mjs';

const shared = setUp();
const LINE = 18; // px
const NAMES = 24; // px from one name to the next

const field = (page) => page.locator('.selection textarea');
const remark = (page) => page.locator('.selection [role=status]').innerText();
const copyButton = (page) => page.locator('.selection').getByText('kopiuj', { exact: true });
const clearButton = (page) => page.locator('.selection').getByText('wyczyść', { exact: true });
const listHeight = (page) => page.locator('.files').evaluate((list) => list.clientHeight);

// The marked rows; a screen reader is told the same.
const picked = (page) => page.locator('.files').evaluate((list) => [...list.querySelectorAll('.file')].flatMap((row, index) => {
  const isPicked = row.classList.contains('picked');
  const told = row.getAttribute('aria-selected');
  if (told !== String(isPicked)) return [`${index}: aria-selected is ${told}`];
  return isPicked ? [index] : [];
}));

async function clickRow(page, index, { at = 300 } = {}) {
  const { x, y, right } = await rowPlace(page, index);
  await page.mouse.click(at === 'end' ? right : x + at, y);
}

async function withCtrl(page, click) {
  await page.keyboard.down('Control');
  await click();
  await page.keyboard.up('Control');
}
const putBack = (page, index, options) => withCtrl(page, () => clickRow(page, index, options));

// `expected` has a line for each of `indexes`. In the field they go in the order of the list, whatever the order
// of picking. Without picked files there is no field, but the line below it is always there.
async function check(page, indexes, expected) {
  const order = indexes.map((_, i) => i).sort((a, b) => indexes[a] - indexes[b]);
  assert.deepEqual(await lines(page), expected && order.map((i) => expected[i]));
  assert.deepEqual(await picked(page), indexes.toSorted((a, b) => a - b));
  assert.match(await page.locator('.selection').innerText(), new RegExp(`^zaznaczone: ${expected?.length ?? 0}\\s+kopiuj\\s+wyczyść\\s+blokada:\\s`));
}

together('selection', () => {
  test('a click on a bar, next to it or in a row without one picks the file, with Ctrl it puts it back', async (t) => {
    const { page, indexOf, problems } = await openGarden(shared, t);
    const [readme, empty, unknown, deep] = ['README.md', 'empty.txt', 'not-downloaded.bin', 'src/a/b/c/deep.mjs'].map(indexOf);
    const list = page.locator('.files');
    assert.equal(await list.getAttribute('aria-multiselectable'), 'true');
    await check(page, [], null);
    const height = await listHeight(page);

    await page.locator('.file').nth(deep).locator('.part').click();
    await check(page, [deep], ['src/a/b/c/deep.mjs  512 B']);
    await clickRow(page, readme, { at: 'end' });
    await check(page, [deep, readme], ['src/a/b/c/deep.mjs  512 B', 'README.md  1000 B']);
    await clickRow(page, empty);
    await clickRow(page, unknown, { at: 0 });
    await check(page, [deep, readme, empty, unknown],
      ['src/a/b/c/deep.mjs  512 B', 'README.md  1000 B', 'empty.txt  0 B', 'not-downloaded.bin  brak treści']);

    // Another click changes nothing. Also a file picked again has its line in the order of the list.
    await clickRow(page, readme);
    await check(page, [deep, readme, empty, unknown],
      ['src/a/b/c/deep.mjs  512 B', 'README.md  1000 B', 'empty.txt  0 B', 'not-downloaded.bin  brak treści']);
    await putBack(page, readme, { at: 2 });
    await check(page, [deep, empty, unknown], ['src/a/b/c/deep.mjs  512 B', 'empty.txt  0 B', 'not-downloaded.bin  brak treści']);
    await clickRow(page, readme);
    await check(page, [deep, empty, unknown, readme],
      ['src/a/b/c/deep.mjs  512 B', 'empty.txt  0 B', 'not-downloaded.bin  brak treści', 'README.md  1000 B']);

    // A place without a file does nothing; the last file put back takes the field away.
    for (const click of [(act) => act(), (act) => withCtrl(page, act)]) {
      await click(async () => page.mouse.click((await rowPlace(page, 0)).x + 300, 500));
      assert.equal((await lines(page)).length, 4);
    }
    for (const index of [deep, empty, unknown]) await putBack(page, index);
    await check(page, [readme], ['README.md  1000 B']);
    await putBack(page, readme);
    await check(page, [], null);
    assert.equal(await listHeight(page), height);
    assert.deepEqual(problems, []);
  });

  test('a small move with the button down is still a click', async (t) => {
    const { page, indexOf } = await openGarden(shared, t);
    const { x, y } = await rowPlace(page, indexOf('README.md'));
    await page.mouse.move(x + 100, y);
    await page.mouse.down();
    await page.mouse.move(x + 140, y + 1, { steps: 4 });
    await page.mouse.up();
    await check(page, [indexOf('README.md')], ['README.md  1000 B']);
  });

  // Rows of bars are so low that a hand which is not quite still lets the button go on the next one.
  for (const [view, step] of [['bars', 6], ['names', NAMES]]) test(`a click that slips to the next row picks the file it began on: ${view}`, async (t) => {
    const { page, indexOf, files, problems } = await openGarden(shared, t, { view });
    const index = indexOf('grows.txt');
    const press = async (from, to, row = index) => {
      const { x, y } = await rowPlace(page, row);
      await page.mouse.move(x + 100, y + from);
      await page.mouse.down();
      await page.mouse.move(x + 101, y + to);
      await page.mouse.up();
    };
    const [first, last] = [-step / 2, step / 2 - 1]; // lines of the row
    await press(last, last + 1);
    await check(page, [index], ['grows.txt  4.0 KB']);
    await withCtrl(page, () => press(first, first - 2));
    await check(page, [], null);
    await press(last, last + 2);
    await check(page, [index], ['grows.txt  4.0 KB']);
    assert.deepEqual([files[index - 1].path, files[index + 1].path], ['empty.txt', 'not-downloaded.bin'], 'neither of the neighbours');

    // Farther than that it is no longer a click.
    await press(first, last + 2 * step, index + 5);
    await check(page, [index], ['grows.txt  4.0 KB']);
    assert.deepEqual(problems, []);
  });

  test('a click that slips marks no invisible text', async (t) => {
    const { page } = await openGarden(shared, t);
    const { x, y } = await rowPlace(page, 3);
    await page.mouse.move(x + 100, y + 2);
    await page.mouse.down();
    await page.mouse.move(x + 101, y + 3);
    await page.mouse.up();
    assert.equal(await page.evaluate(() => String(getSelection())), '');
  });

  test('quick clicks and clicks with Shift are not lost', async (t) => {
    const { page, indexOf } = await openGarden(shared, t);
    const { x, y } = await rowPlace(page, indexOf('README.md'));
    await page.mouse.dblclick(x + 300, y);
    await check(page, [indexOf('README.md')], ['README.md  1000 B']);
    await withCtrl(page, () => page.mouse.dblclick(x + 300, y));
    await check(page, [], null);
    await page.mouse.dblclick(x + 300, y);
    await page.keyboard.down('Shift');
    await clickRow(page, indexOf('grows.txt'));
    await page.keyboard.up('Shift');
    await check(page, [indexOf('README.md'), indexOf('grows.txt')], ['README.md  1000 B', 'grows.txt  4.0 KB']);
  });

  test('a tap picks a file', async (t) => {
    const { page, indexOf } = await openGarden(shared, t, { touch: true, width: 900 });
    for (const name of ['README.md', 'grows.txt']) {
      const { x, y } = await rowPlace(page, indexOf(name));
      await page.touchscreen.tap(x + 300, y);
    }
    await check(page, [indexOf('README.md'), indexOf('grows.txt')], ['README.md  1000 B', 'grows.txt  4.0 KB']);
  });

  test('the view with names: the same, and a part of a name can still be marked', async (t) => {
    const { page, indexOf, problems } = await openGarden(shared, t, { view: 'names' });
    const [readme, empty, grows, unknown] = ['README.md', 'empty.txt', 'grows.txt', 'not-downloaded.bin'].map(indexOf);
    await page.locator('.files .base').nth(readme).click();
    await clickRow(page, empty, { at: 'end' });
    await clickRow(page, unknown);
    await clickRow(page, grows, { at: 1 }); // the wall of the frame
    const all = ['README.md  1000 B', 'empty.txt  0 B', 'not-downloaded.bin  brak treści', 'grows.txt  4.0 KB'];
    await check(page, [readme, empty, unknown, grows], all);

    const { x, y, width } = await page.locator('.files .base').nth(readme).boundingBox();
    await page.mouse.move(x + 1, y + 9);
    await page.mouse.down();
    await page.mouse.move(x + width - 1, y + 9, { steps: 5 });
    await page.mouse.up();
    assert.equal(await page.evaluate(() => String(getSelection())), 'README.md');
    await check(page, [readme, empty, unknown, grows], all);

    for (const index of [readme, empty]) await putBack(page, index);
    await check(page, [unknown, grows], all.slice(2));
    assert.deepEqual(problems, []);
  });

  test('names: a click on marked text picks the file, a double click marks a word and leaves the file as it was', async (t) => {
    const { page, indexOf } = await openGarden(shared, t, { view: 'names' });
    const readme = indexOf('README.md');
    const { x, y, width } = await page.locator('.files .base').nth(readme).boundingBox();
    const marked = () => page.evaluate(() => String(getSelection()));
    await page.mouse.move(x + 1, y + 9);
    await page.mouse.down();
    await page.mouse.move(x + width - 1, y + 9, { steps: 5 });
    await page.mouse.up();
    assert.equal(await marked(), 'README.md');
    await check(page, [], null);
    await page.waitForTimeout(600); // the next click is not a double one
    await page.mouse.click(x + 20, y + 9);
    await check(page, [readme], ['README.md  1000 B']);

    await page.locator('.files').focus();
    await page.keyboard.press('Control+a');
    assert.match(await marked(), /README\.md/);
    await clickRow(page, indexOf('empty.txt'));
    await check(page, [readme, indexOf('empty.txt')], ['README.md  1000 B', 'empty.txt  0 B']);

    await page.waitForTimeout(600);
    await page.mouse.dblclick(x + 20, y + 9);
    assert.match(await marked(), /^README/);
    await check(page, [readme, indexOf('empty.txt')], ['README.md  1000 B', 'empty.txt  0 B']);
  });

  test('names: the whole row can be clicked, also below the frame and when scrolled sideways', async (t) => {
    const { page, indexOf } = await openGarden(shared, t, { view: 'names', width: 900 });
    const { x, y } = await rowPlace(page, indexOf('README.md'));
    for (const line of [-NAMES / 2 + 1, NAMES / 2 - 1]) { // the first and the last line of the row
      await page.mouse.click(x + 200, y + line);
      await check(page, [indexOf('README.md')], ['README.md  1000 B']);
      await withCtrl(page, () => page.mouse.click(x + 300, y + line));
      await check(page, [], null);
    }
    await page.locator('.files').evaluate((list) => { list.scrollLeft = 1e6; });
    await clickRow(page, indexOf('README.md'));
    await check(page, [indexOf('README.md')], ['README.md  1000 B']);
  });

  // A name is also something to click, so its colour says that another click would change nothing.
  for (const [view, height] of [['bars', 5], ['names', 'a file with a name']]) test(`only the first square of a picked file and the colour of its name change, also without a visible bar: ${view}`, async (t) => {
    const { page, files, indexOf } = await openGarden(shared, t, { view });
    await pickOption(page, 'liniowa');
    const { x, y, width } = await page.locator('.files').boundingBox();
    const names = page.locator('.file .base');
    // The pixels right of the squares, without the names of those files.
    const picture = async (without) => {
      await page.mouse.move(100, 500);
      await repaint(page);
      const clip = { x: x + GUTTER.files, y, width: Math.floor(width) - GUTTER.files, height: files.length * (view === 'bars' ? 6 : NAMES) };
      const { pixels, width: line } = await readPixels(page, clip);
      if (view === 'names') for (const index of without) {
        const box = await names.nth(index).boundingBox();
        const [left, right] = [Math.floor(box.x - clip.x) - 1, Math.ceil(box.x + box.width - clip.x) + 1]; // smoothed letters may reach out of it
        for (let row = Math.floor(box.y - clip.y); row < box.y + box.height - clip.y; row += 1) pixels.fill(0, row * line + left, row * line + right);
      }
      return Buffer.from(pixels.buffer);
    };
    const picks = ['empty.txt', 'not-downloaded.bin', 'src/a/b/c/deep.mjs', 'README.md'].map(indexOf);
    const before = [];
    for (const [count] of picks.entries()) before.push(await picture(picks.slice(0, count + 1)));
    for (const [count, index] of picks.entries()) {
      const picked = picks.slice(0, count + 1);
      await clickRow(page, index);
      assert.ok(before[count].equals(await picture(picked)), `${files[index].path}: everything else stays as it was`);
      await checkSquares(page, { files: { rows: files.map((_, i) => i), height, picked } });
      const roles = await Promise.all((await names.all()).map(roleOf));
      assert.deepEqual(roles, view === 'names' ? files.map((_, i) => (picked.includes(i) ? 'current' : 'accent')) : []);
    }
  });

  test('a picked bar that is pointed at differs from one that is only picked', async (t) => {
    const { page, indexOf } = await openGarden(shared, t);
    for (const name of ['README.md', 'empty.txt']) {
      const look = async () => {
        const { x, y, right } = await rowPlace(page, indexOf(name));
        return [...(await readPixels(page, { x, y: y - 3, width: right + 2 - x, height: 6 })).pixels].join();
      };
      await clickRow(page, indexOf(name));
      const both = await look();
      await page.mouse.move(100, 500);
      assert.notEqual(await look(), both, name);
    }
  });

  for (const view of ['bars', 'names']) test(`Enter and Space pick the file pointed at: ${view}`, async (t) => {
    const { mock, page, problems } = await shared.open(t, { view, prepare: (server) => { server.failRefresh = true; } });
    const repo = mock.repos.get('landscape');
    await waitForFiles(page, repo.find(repo.head).subject);
    const paths = repo.files(repo.head).files.map((file) => file.path);
    const list = page.locator('.files');
    const pickedPaths = async () => (await lines(page))?.map((line) => line.replace(/ {2}[\d.]+ \S+$/, ''));
    // Clicks leave the focus in the list, but nothing is pointed at when the pointer has left.
    await clickRow(page, 9);
    await putBack(page, 9);
    await pointAtNothing(page);
    assert.ok(await list.evaluate((element) => element === document.activeElement));
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    await check(page, [], null);

    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    assert.deepEqual(await picked(page), [0]);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Space');
    assert.deepEqual(await picked(page), [0, 2]);
    assert.deepEqual(await pickedPaths(), [paths[0], paths[2]]);
    assert.equal(await list.evaluate((element) => element.scrollTop), 0, 'Space does not scroll');
    for (const key of ['Enter', 'Space', 'Alt+Enter', 'Alt+Space', 'Alt+Control+Enter']) await page.keyboard.press(key);
    assert.deepEqual(await picked(page), [0, 2], 'already picked, and Alt means something else');
    // The active option of the list box says whether it is picked.
    const active = () => list.evaluate((element) => document.getElementById(element.getAttribute('aria-activedescendant')).ariaSelected);
    for (const key of ['Control+Enter', 'Meta+Enter', 'Control+Space']) {
      assert.equal(await active(), 'true');
      await page.keyboard.press(key);
      assert.deepEqual(await pickedPaths(), [paths[0]], key);
      assert.equal(await active(), 'false');
      await page.keyboard.press('Space');
      assert.deepEqual(await pickedPaths(), [paths[0], paths[2]]);
    }
    assert.ok(await list.evaluate((element) => element === document.activeElement), 'the keyboard stays in the list');

    // Pointed at with the mouse, picked with a key.
    const { x, y } = await rowPlace(page, 20);
    await page.mouse.move(x + 200, y);
    await page.keyboard.press('Enter');
    assert.deepEqual(await pickedPaths(), [paths[0], paths[2], paths[20]]);
    assert.deepEqual(problems, []);
  });

  test('a key held down does it once, for the file that was pointed at then', async (t) => {
    const { page } = await openGarden(shared, t);
    await page.locator('.files').focus();
    for (const [key, ctrl, expected] of [['Enter', false, [1]], ['Space', false, [1]], ['Space', true, []]]) {
      if (ctrl) await page.keyboard.down('Control');
      for (const index of [1, 2, 3]) {
        const { x, y } = await rowPlace(page, index);
        await page.mouse.move(x + 300, y);
        await page.keyboard.down(key); // all but the first one are repeats
      }
      await page.keyboard.up(key);
      if (ctrl) await page.keyboard.up('Control');
      assert.deepEqual(await picked(page), expected, key);
    }
  });

  test('the file picked with a key stays in sight', async (t) => {
    const { page } = await shared.open(t, { prepare: (server) => { server.failRefresh = true; } });
    await waitForFiles(page, /./);
    await page.locator('.files').focus();
    await page.keyboard.press('End');
    for (const key of ['Enter', 'ArrowUp', 'Space', 'ArrowUp', 'Enter']) {
      await page.keyboard.press(key);
      const [row, list] = await page.evaluate(() => ['#pointed', '.files'].map((name) => document.querySelector(name).getBoundingClientRect().bottom));
      assert.ok(row <= list, `${key}: ${row} > ${list}`);
    }
    assert.equal((await lines(page)).length, 3);
  });

  test('„wyczyść” gives the keyboard back to the list', async (t) => {
    const { page } = await openGarden(shared, t);
    await page.locator('.files').focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await check(page, [1], ['empty.txt  0 B']);
    await clearButton(page).focus();
    await page.keyboard.press('Enter');
    await check(page, [], null);
    assert.ok(await page.locator('.files').evaluate((list) => list === document.activeElement));
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    assert.equal((await picked(page)).length, 1);
  });

  test('coming back from the field with keys shows where the focus is', async (t) => {
    const { page } = await openGarden(shared, t);
    const hasPlace = async () => [await page.evaluate(() => document.activeElement.classList[0]), await page.locator('#pointed').count()];
    await page.locator('.files').focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    assert.deepEqual(await hasPlace(), ['files', 1]);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    assert.deepEqual(await hasPlace(), ['files', 1], 'Shift+Tab');
    await clearButton(page).focus();
    await page.keyboard.press('Enter');
    assert.deepEqual(await hasPlace(), ['files', 1], 'the button that puts all files back');
  });

  test('lines of a comparison have signs and both sizes; a file that a version does not have says so', async (t) => {
    const { page, indexOf, problems } = await openGardenComparison(shared, t);
    const names = ['grows.txt', 'old.txt', 'src/new.mjs', 'not-downloaded.bin', 'README.md', 'rewritten.txt', 'empty.txt'];
    for (const name of names) await clickRow(page, indexOf(name));
    await check(page, names.map(indexOf), [
      '~ grows.txt  1.0 KB → 4.0 KB',
      '− old.txt  2.9 KB',
      '+ src/new.mjs  5.9 KB',
      '+ not-downloaded.bin  brak treści',
      'README.md  1000 B, identyczny',
      '~ rewritten.txt  2.0 KB → 2.0 KB',
      'empty.txt  0 B, identyczny',
    ]);

    // The squares choose versions and leave the picked files alone.
    await versions(page).nth(3).locator('.check').click();
    await waitForFiles(page, 'Hostile');
    await page.waitForFunction(() => document.querySelector('.what:not(.pair)'));
    assert.deepEqual(await lines(page), ['empty.txt  0 B', 'grows.txt  4.0 KB', 'not-downloaded.bin  brak treści', 'README.md  1000 B',
      'rewritten.txt  2.0 KB', 'src/new.mjs  5.9 KB', 'old.txt  nie ma w tej wersji'], 'those that are not there go last');
    assert.equal((await picked(page)).length, 6);

    for (const index of [3, 0]) await versions(page).nth(index).locator('.check').click();
    await waitForFiles(page, 'Start');
    await page.waitForFunction(() => document.querySelector('.what:not(.pair)'));
    assert.deepEqual(await lines(page), ['empty.txt  0 B', 'grows.txt  1.0 KB', 'old.txt  2.9 KB', 'README.md  1000 B', 'rewritten.txt  2.0 KB',
      'not-downloaded.bin  nie ma w tej wersji', 'src/new.mjs  nie ma w tej wersji']);
    assert.equal((await picked(page)).length, 5);
    assert.deepEqual(problems, []);
  });

  test('hostile names are text and take one line each', async (t) => {
    const breaks = { 'a\rb': 'a<U+000D>b', 'a\r\nb': 'a<U+000D>↵b', 'a\u0085b': 'a<U+0085>b', 'a\u2028b\u2029c': 'a<U+2028>b<U+2029>c', 'a\tb\u000bc\u000c': 'a⇥b<U+000B>c<U+000C>' };
    const { page, files, problems } = await openGarden(shared, t, {
      prepare: (server) => {
        server.failRefresh = true;
        server.repos.get('garden').commit('Hostile line breaks', Object.fromEntries(Object.keys(breaks).map((path) => [path, 7])));
      },
    });
    const shownAs = {
      ...breaks,
      [HOSTILE.html]: '<img src=x onerror="document.title=1">.html',
      [HOSTILE.newline]: 'docs/line↵break<U+0007>.txt',
      [HOSTILE.long]: HOSTILE.long,
      [HOSTILE.spaces]: 'docs/spaces at the end␣␣',
      [HOSTILE.reversed]: 'docs/<U+202E>txt.exe',
    };
    const indexes = Object.keys(shownAs).map((path) => files.findIndex((file) => file.path === path));
    for (const index of indexes) await clickRow(page, index);
    const sizes = ['7 B', '7 B', '7 B', '7 B', '7 B', '4.9 KB', '300 B', '11.7 KB', '80 B', '90 B'];
    await check(page, indexes, Object.values(shownAs).map((name, i) => `${name}  ${sizes[i]}`));
    assert.equal(await page.locator('.selection img').count(), 0);
    assert.match(await page.title(), /^garden/);
    assert.deepEqual(problems, []);
  });

  test('files stay picked in the other view, scale, scope and version, until another repository', async (t) => {
    const { mock, page, indexOf, problems } = await openGardenComparison(shared, t);
    const expected = ['~ grows.txt  1.0 KB → 4.0 KB', 'README.md  1000 B, identyczny', '− old.txt  2.9 KB'];
    const indexes = ['grows.txt', 'README.md', 'old.txt'].map(indexOf);
    for (const index of indexes) await clickRow(page, index);
    await check(page, indexes, expected);
    for (const option of ['liniowa', 'tak', 'log₂', 'nie']) {
      await pickOption(page, option);
      await check(page, indexes, expected);
    }

    // README.md did not change: its row goes away, its line stays.
    await pickOption(page, 'różnice');
    assert.deepEqual(await lines(page), [expected[0], expected[2], expected[1]]);
    assert.equal((await picked(page)).length, 2);
    await pickOption(page, 'wszystkie');
    await check(page, indexes, expected);

    // An error has no files to show; the next version has them again, together with those that it changed.
    mock.fail('/files/', 500, 'internal');
    await versions(page).nth(2).click();
    await title(page).getByText('błąd serwera').waitFor();
    assert.equal(await lines(page), null);
    mock.fail('/files/');
    await versions(page).nth(2).click();
    await waitForFiles(page, 'Zmień');
    assert.deepEqual(await lines(page), ['grows.txt  4.0 KB', 'README.md  1000 B', 'rewritten.txt  2.0 KB', 'shrinks.txt  1.0 KB', 'src/new.mjs  5.9 KB',
      'old.txt  nie ma w tej wersji']);

    // Another repository has a README.md too.
    await page.locator('.repos').getByText('landscape').click();
    await page.locator('.file').nth(100).waitFor();
    await check(page, [], null);
    await page.locator('.repos').getByText('garden').click();
    await waitForFiles(page, 'Hostile');
    await check(page, [], null);
    await clickRow(page, 1);
    assert.equal((await lines(page)).length, 1, 'nothing is left of the old ones');
    assert.deepEqual(problems, []);
  });

  test('a repository without versions also ends the picking', async (t) => {
    const { page } = await openGarden(shared, t);
    await clickRow(page, 1);
    await page.locator('.repos').getByText('meadow').click();
    await page.getByText('to repo nie ma jeszcze żadnej wersji').waitFor();
    await page.locator('.repos').getByText('garden').click();
    await waitForFiles(page, 'Hostile');
    await check(page, [], null);
  });

  test('after a refresh the lines have the sizes of the new version', async (t) => {
    const { mock, page } = await shared.open(t, { address: '#repo=garden' });
    await waitForFiles(page, 'Hostile');
    await page.locator('.refresh span').filter({ hasText: /^stan z/ }).waitFor();
    await waitForFiles(page, 'Hostile');
    await clickRow(page, 4);
    await clickRow(page, 2);
    await check(page, [4, 2], ['README.md  1000 B', 'grows.txt  4.0 KB']);
    mock.repos.get('garden').commitUpstream('Upstream news', { 'README.md': 2048, 'grows.txt': null, 'A.txt': 5 });
    await page.getByText('odśwież', { exact: true }).click();
    await waitForFiles(page, 'Upstream news');
    assert.deepEqual(await lines(page), ['README.md  2.0 KB', 'grows.txt  nie ma w tej wersji']);
    assert.deepEqual(await picked(page), [4]);
  });

  test('„wyczyść” puts all files back', async (t) => {
    const { page, problems } = await openGarden(shared, t);
    const height = await listHeight(page);
    for (const index of [1, 2, 3]) await clickRow(page, index);
    assert.equal((await lines(page)).length, 3);
    await clearButton(page).click();
    await check(page, [], null);
    assert.equal(await listHeight(page), height, 'the list has its room back');
    await clickRow(page, 2);
    await check(page, [2], ['grows.txt  4.0 KB']);
    assert.deepEqual(problems, []);
  });

  test('bars do not move under the pointer', async (t) => {
    const { mock, page } = await shared.open(t, { prepare: (server) => { server.failRefresh = true; } });
    const repo = mock.repos.get('landscape');
    await waitForFiles(page, repo.find(repo.head).subject);
    await page.locator('.files').evaluate((list) => { list.scrollTop = 6 * 500; });
    const indexes = [510, 511, 530, 545, 512, 560, 501, 520, 521, 522, 523]; // more than the field shows at once
    const { x } = await rowPlace(page, 0);
    const look = (index, y) => page.evaluate(([i, left, top]) => {
      const row = document.querySelectorAll('.file')[i];
      const under = document.elementFromPoint(left, top).closest('.file');
      return {
        isUnder: under === row,
        place: row.getBoundingClientRect().toJSON(),
        part: row.firstChild.getBoundingClientRect().toJSON(),
        scrolled: document.querySelector('.files').scrollTop,
      };
    }, [index, x + 300, y]);
    const height = await headerHeight(page);
    for (const [action, act, count] of [
      ['a click', clickRow, indexes.length], ['another one', clickRow, indexes.length], ['a click with Ctrl', putBack, 0], ['another one with Ctrl', putBack, 0],
    ]) {
      for (const index of indexes) {
        const { y } = await rowPlace(page, index);
        const before = await look(index, y);
        assert.ok(before.isUnder);
        await act(page, index);
        await nextFrame(page);
        assert.deepEqual(await look(index, y), before, `row ${index}, ${action}`);
        assert.equal(await headerHeight(page), height);
      }
      assert.equal((await lines(page))?.length ?? 0, count, action);
    }
  });

  test('at the end of the list, putting the last file back does not move the bars', async (t) => {
    const { page } = await shared.open(t, { prepare: (server) => { server.failRefresh = true; } });
    await waitForFiles(page, /./);
    const list = page.locator('.files');
    const index = await page.locator('.file').count() - 20;
    const end = await list.evaluate((element) => element.scrollHeight);
    for (const [left, act] of [[1, clickRow], [0, putBack]]) {
      await list.evaluate((element) => { element.scrollTop = element.scrollHeight; });
      const { y } = await rowPlace(page, index);
      await act(page, index);
      assert.equal((await lines(page))?.length ?? 0, left);
      assert.equal((await rowPlace(page, index)).y, y, 'the bar is still under the pointer');
    }
    await page.mouse.move(100, 500);
    assert.equal(await list.evaluate((element) => element.scrollHeight), end, 'nothing is left after the last file');
  });

  test('the field does not change the lengths of bars', async (t) => {
    const files = Object.fromEntries(Array.from({ length: 130 }, (_, i) => [`${i}.txt`, 1000 + i])); // just fit without the field
    const { page } = await shared.open(t, {
      address: '#repo=meadow',
      prepare: (server) => { server.failRefresh = true; server.repos.get('meadow').commit('Many', files); },
    });
    await waitForFiles(page, 'Many');
    const look = () => page.locator('.files').evaluate((list) => ({
      width: list.querySelectorAll('.part')[5].getBoundingClientRect().width, scrolls: list.scrollHeight > list.clientHeight,
    }));
    const { width, scrolls } = await look();
    assert.equal(scrolls, false);
    await clickRow(page, 5);
    await nextFrame(page);
    assert.deepEqual(await look(), { width, scrolls: true });
  });

  test('the field never brings a button under the pointer', async (t) => {
    const { page } = await shared.open(t, { prepare: (server) => { server.failRefresh = true; } });
    await waitForFiles(page, /./);
    const buttons = await page.locator('.selection button').all();
    assert.equal(buttons.length, 4);
    const boxes = () => Promise.all(buttons.map((button) => button.boundingBox()));
    const places = await boxes();
    await clickRow(page, 3);
    const { x, y } = await field(page).boundingBox(); // with one line
    for (const index of [4, 5, 6]) {
      assert.deepEqual(await boxes(), places, 'the buttons stay where they are when the field comes and grows');
      await clickRow(page, index);
    }
    // A double click on a file, in the place that the field takes after the first half of it.
    const list = page.locator('.files');
    for (const line of [2, 10, 20]) {
      await clearButton(page).click();
      await check(page, [], null);
      assert.deepEqual(await boxes(), places);
      const index = await list.evaluate((element, top) => (
        [...element.querySelectorAll('.file')].findIndex((row) => row.getBoundingClientRect().bottom > top)), y + line);
      await page.mouse.dblclick(x + 20, y + line);
      assert.deepEqual(await picked(page), [index]);
      assert.equal(await remark(page), '', 'not copied');
      const { bottom, end } = await list.evaluate((element, i) => (
        { bottom: element.querySelectorAll('.file')[i].getBoundingClientRect().bottom, end: element.getBoundingClientRect().bottom }), index);
      assert.ok(Math.abs(end - bottom) < 1, `the file is right above the field, not in the middle of the list: ${bottom}, ${end}`);
    }
  });

  test('the buttons stay in their place whatever the number of picked files is', async (t) => {
    const { page } = await shared.open(t, { address: '#repo=landscape', prepare: (server) => { server.failRefresh = true; } });
    await waitForFiles(page, '');
    const places = () => page.locator('.selection button').evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().left));
    const before = await places();
    assert.equal(before.length, 4);
    const { x, y } = await rowPlace(page, 10);
    await page.mouse.click(x + 300, y);
    assert.deepEqual(await places(), before);
    for (const type of await page.locator('.legend button').all()) await type.click({ force: true });
    assert.match(await page.locator('.selection .facts > span').first().innerText(), /^zaznaczone: \d{4}$/);
    assert.deepEqual(await places(), before);
  });

  test('a long line alone is not covered by the scrollbar', async (t) => {
    const { page, indexOf } = await openGarden(shared, t, { width: 900 });
    for (const name of [HOSTILE.long, 'README.md', 'empty.txt']) {
      await clickRow(page, indexOf(name));
      const [seen, all] = await field(page).evaluate((area) => [area.clientHeight, area.scrollHeight]);
      const count = (await lines(page)).length;
      assert.equal(Math.floor(seen / LINE), count, `${seen} px for ${count} lines`);
      assert.equal(all, seen, 'nothing to scroll');
    }
  });

  test('in a low window the field leaves room for the list', async (t) => {
    const { page, files } = await openGarden(shared, t); // its longest name makes the header high
    for (let index = 0; index < 10; index += 1) await clickRow(page, index);
    for (const [width, height, room] of [[1440, 500, 60], [900, 400, 60], [1000, 400, 60], [1440, 300, 60], [700, 400, 30], [900, 300, 0]]) {
      await page.setViewportSize({ width, height });
      const size = `${width} × ${height} px`;
      const { list, text, end } = await page.evaluate(() => ({
        list: document.querySelector('.files').clientHeight,
        text: document.querySelector('.selection textarea').clientHeight,
        end: Math.max(...[...document.querySelectorAll('.selection, .selection *')].map((part) => part.getBoundingClientRect().bottom)),
      }));
      assert.ok(list >= room, `${size}: ${list} px of the list`);
      assert.ok(text >= LINE, `${size}: ${text} px of the text`);
      assert.ok(end <= height, `${size}: the field ends at ${end} px`);
    }
    await page.setViewportSize({ width: 700, height: 400 });
    await putBack(page, 0);
    assert.equal((await lines(page)).length, Math.min(files.length, 10) - 1, 'a file can still be put back');
  });

  test('up to eight files are seen at once, more of them scroll', async (t) => {
    const { mock, page } = await shared.open(t, { prepare: (server) => { server.failRefresh = true; } });
    const repo = mock.repos.get('landscape');
    await waitForFiles(page, repo.find(repo.head).subject);
    const look = () => field(page).evaluate(({ clientHeight, scrollHeight, scrollTop }) => ({
      seen: clientHeight, isAtEnd: scrollTop + clientHeight === scrollHeight, canScroll: scrollHeight > clientHeight,
    }));
    for (let n = 1; n <= 12; n += 1) {
      await clickRow(page, n * 3);
      const { seen, isAtEnd, canScroll } = await look();
      assert.equal((await lines(page)).length, n);
      assert.equal(Math.floor(seen / LINE), Math.min(n, 8), `${n} files`);
      assert.deepEqual([canScroll, isAtEnd], [n > 8, true], 'the newest line is in sight');
    }
    // Putting back the last one leaves the end in sight; reading the field does not scroll the list.
    await putBack(page, 36);
    assert.equal((await lines(page)).length, 11);
    assert.equal((await look()).isAtEnd, true);
    const place = await field(page).boundingBox();
    await page.mouse.move(place.x + 100, place.y + 50);
    await page.mouse.wheel(0, -1000);
    await page.waitForFunction(() => document.querySelector('.selection textarea').scrollTop === 0);
    assert.equal(await page.locator('.files').evaluate((list) => list.scrollTop), 0);
    const { bottom, view } = await page.locator('.selection').evaluate((box) => ({ bottom: box.getBoundingClientRect().bottom, view: innerHeight }));
    assert.equal(bottom, view, 'the field ends with the window');
  });
});

// The clipboard is one for the whole browser, so these run one after another.

async function readClipboard(t, mock) {
  const context = await shared.browser.newContext({ permissions: ['clipboard-read'] });
  t.after(() => context.close());
  const page = await context.newPage();
  await page.goto(mock.url);
  return page.evaluate(() => navigator.clipboard.readText());
}

test('„kopiuj” puts all lines on the clipboard', async (t) => {
  const { mock, page, indexOf, problems } = await openGardenComparison(shared, t);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: mock.url });
  for (const name of ['old.txt', 'grows.txt', 'docs/line\nbreak\u0007.txt']) await clickRow(page, indexOf(name));
  await copyButton(page).click();
  await page.locator('.selection').getByText('skopiowano').waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()),
    '~ grows.txt  1.0 KB → 4.0 KB\n− old.txt  2.9 KB\n+ docs/line↵break<U+0007>.txt  300 B');
  await clickRow(page, indexOf('README.md'));
  assert.equal(await remark(page), '', 'the new line is not copied yet');
  await copyButton(page).focus();
  await page.keyboard.press('Enter');
  await page.locator('.selection').getByText('skopiowano').waitFor();
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /\nREADME\.md {2}1000 B, identyczny\n/);
  assert.deepEqual(problems, []);
});

for (const [kind, withoutClipboard] of Object.entries({
  'without the permission': false,
  'in a browser that does not offer it': true,
})) {
  test(`„kopiuj” ${kind} marks the text for Ctrl+C`, async (t) => {
    const { mock, page, indexOf, problems } = await openGarden(shared, t);
    if (withoutClipboard) await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
    for (const name of ['README.md', 'empty.txt', 'src/new.mjs']) await clickRow(page, indexOf(name));
    const text = 'empty.txt  0 B\nREADME.md  1000 B\nsrc/new.mjs  5.9 KB';
    await copyButton(page).click();
    await page.locator('.selection').getByText('naciśnij Ctrl+C').waitFor();
    const marked = await field(page).evaluate((area) => area === document.activeElement && area.value.slice(area.selectionStart, area.selectionEnd));
    assert.equal(marked, text);
    await page.keyboard.type('x');
    assert.equal(await field(page).inputValue(), text, 'the text is only to be read');
    await page.keyboard.press('Control+c');
    assert.equal(await readClipboard(t, mock), text);

    // Marked text in the field does not take the next click away.
    await clickRow(page, indexOf('grows.txt'));
    assert.deepEqual(await lines(page), text.split('\n').toSpliced(1, 0, 'grows.txt  4.0 KB'));
    assert.equal(await remark(page), '');
    assert.deepEqual(problems, []);
  });
}

together('from the list to the field and back', () => {
  // A picked file under the pointer has everything that a row can have. Its line of pixels between the squares and the
  // scrollbar has the first bar, and nothing before or after it.
  async function checkAround(page, index, start, message) {
    const { x, y } = await rowPlace(page, index);
    await page.mouse.move(x + 300, y);
    const row = page.locator('.file').nth(index);
    assert.deepEqual(await row.evaluate((element) => [element.id, element.ariaSelected]), ['pointed', 'true'], message);
    const { width, room, bar, height } = await row.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const { left, right, top, bottom } = element.querySelector('.part').getBoundingClientRect();
      return { width: box.width, height: box.height, room: box.top, bar: { left: left - box.left, right: right - box.left, top: top - box.top, bottom: bottom - box.top } };
    });
    assert.equal(bar.left, start, message);
    const { pixels } = await readPixels(page, { x: x + GUTTER.files, y: room, width: width - GUTTER.files, height });
    const painted = (line) => [...pixels.subarray(line * (width - GUTTER.files), (line + 1) * (width - GUTTER.files))]
      .flatMap((colour, at) => (colour === 0 ? [] : [at + GUTTER.files]));
    for (let line = 0; line < height; line += 1) {
      const columns = painted(line);
      if (columns.length) {
        assert.deepEqual([columns[0], columns.length], [start, columns.at(-1) - start + 1], `${message}: line ${line} has one piece, the bar`);
      }
      if (line >= bar.top && line < bar.bottom) assert.ok(Math.abs(columns.at(-1) + 1 - bar.right) <= 0.5, `${message}: the bar ends where it should`);
    }
  }

  test('no line leads to the bar of a file or from it, at any depth and height', async (t) => {
    const { page, indexOf } = await openGarden(shared, t);
    const starts = { 'README.md': 24, 'src/index.mjs': 40, 'src/a/b/c/deep.mjs': 88 };
    for (const path of Object.keys(starts)) await clickRow(page, indexOf(path));
    for (const key of ['0', '+', '+', '+', '0', '-', '-', '-', '-']) {
      await page.keyboard.press(key);
      for (const [path, start] of Object.entries(starts)) await checkAround(page, indexOf(path), start, `${path} after ${key}`);
    }
  });

  test('nor in a comparison', async (t) => {
    const { page, files, indexOf } = await openGardenComparison(shared, t);
    const byStatus = ['same', 'changed', 'removed', 'added'].map((status) => files.find((file) => file.status === status && (file.toSize ?? file.fromSize) > 0));
    for (const { path } of byStatus) await clickRow(page, indexOf(path));
    for (const order of ['foldery', 'często zmieniane']) {
      await pickOption(page, order);
      for (const { path, status } of byStatus) {
        const index = await page.locator('.file').evaluateAll((rows, name) => rows.findIndex((row) => row.ariaLabel.replace(/^[+−~] /, '').startsWith(`${name},`)), path);
        await checkAround(page, index, 24 + 16 * (path.split('/').length - 1), `${order}, ${status}`);
      }
    }
  });

  for (const [view, step] of [['bars', 6], ['names', NAMES]]) test(`a file that the field would cover is lifted above it, no further than needed: ${view}`, async (t) => {
    const { page } = await shared.open(t, { view, prepare: (server) => { server.failRefresh = true; } });
    await waitForFiles(page, /./);
    const list = page.locator('.files');
    await list.evaluate((element, top) => { element.scrollTop = top; }, step * 300);
    const look = (index) => list.evaluate((element, i) => {
      const box = element.getBoundingClientRect();
      const row = element.querySelectorAll('.file')[i].getBoundingClientRect();
      return { scrollTop: element.scrollTop, above: row.top - box.top, below: box.top + element.clientHeight - row.bottom };
    }, index);
    const last = 300 + Math.floor(await listHeight(page) / step) - 1;
    await clickRow(page, last);
    assert.deepEqual(await picked(page), [last]);
    const lifted = await look(last);
    assert.ok(lifted.scrollTop > step * 300, 'the list had to move');
    assert.ok(Math.abs(lifted.below) < 1, `right above the field: ${lifted.below}`);

    // One that is in sight stays where it is, also when it is put back.
    await clickRow(page, last - 10);
    const { scrollTop } = await look(last);
    assert.ok(scrollTop - lifted.scrollTop <= LINE, 'only for the new line');
    const before = await look(last - 10);
    await putBack(page, last - 10);
    assert.equal((await look(last - 10)).above, before.above);
    assert.deepEqual(await picked(page), [last]);
  });

  test('lines go in the order of the list, whichever it is', async (t) => {
    const { mock, page, problems } = await shared.open(t, { prepare: (server) => { server.failRefresh = true; } });
    const repo = mock.repos.get('landscape');
    await waitForFiles(page, repo.find(repo.head).subject);
    for (const index of [70, 3, 55, 20, 41, 8, 66]) await clickRow(page, index);
    const orders = [];
    for (const view of ['bars', 'names']) {
      await pickView(page, view);
      for (const order of ['foldery', 'największe', 'często zmieniane']) {
        await pickOption(page, order);
        const listed = await page.locator('.file.picked').evaluateAll((rows) => rows.map((row) => row.querySelector('.name')?.textContent ?? row.ariaLabel.replace(/, [^,]*$/, '')));
        const written = (await lines(page)).map((line) => line.split('  ')[0]);
        assert.equal(listed.length, 7);
        assert.deepEqual(written, listed, `${view}, ${order}`);
        orders.push(written.join());
      }
    }
    assert.equal(new Set(orders).size, 3, 'three different orders, the same in both views');
    assert.deepEqual(problems, []);
  });

  // Clicks the middle of a line of the field, which must be in sight.
  async function clickLine(page, index) {
    const place = await field(page).evaluate((text, i) => {
      const { left, top } = text.getBoundingClientRect();
      const style = getComputedStyle(text);
      return { x: left + parseFloat(style.paddingLeft) + 30, y: top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop) - text.scrollTop + (i + 0.5) * parseFloat(style.lineHeight) };
    }, index);
    await page.mouse.click(place.x, place.y);
  }

  for (const [view, step] of [['bars', 6], ['names', NAMES]]) test(`a click on a line brings its file to the middle and points at it: ${view}`, async (t) => {
    const { mock, page, problems } = await shared.open(t, { view, prepare: (server) => { server.failRefresh = true; } });
    const repo = mock.repos.get('landscape');
    await waitForFiles(page, repo.find(repo.head).subject);
    const list = page.locator('.files');
    const indexes = [2, 700, 1500];
    for (const index of indexes) {
      await list.evaluate((element, top) => new Promise((resolve) => { // rows that come into sight are there with the next frame
        element.scrollTop = top;
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      }), Math.max(0, index * step - 200));
      await clickRow(page, index);
    }
    assert.deepEqual(await picked(page), indexes);
    const text = await lines(page);
    const pointed = () => page.locator('.file').evaluateAll((rows) => rows.findIndex((row) => row.id === 'pointed'));
    for (const line of [1, 2, 0, 1]) {
      await clickLine(page, line);
      assert.equal(await pointed(), indexes[line]);
      assert.equal(await page.locator('.pointed > :first-child').textContent(), text[line], 'the header tells the same');
      const { top, height, scrollTop } = await list.evaluate((element) => ({ top: element.getBoundingClientRect().top, height: element.clientHeight, scrollTop: element.scrollTop }));
      const { y } = await rowPlace(page, indexes[line]);
      if (line === 0) assert.equal(scrollTop, 0, 'near the beginning there is nothing to scroll');
      else assert.ok(Math.abs(y - (top + height / 2)) <= 1, `${y} is not the middle of ${top} + ${height}`);
    }
    await pickOption(page, 'liniowa');
    assert.equal(await pointed(), indexes[1], 'in another scale it is still the one');
    assert.deepEqual(await picked(page), indexes, 'nothing is put back');
    assert.deepEqual(await lines(page), text);
    assert.deepEqual(problems, []);
  });

  test('marking a part of the text does not move the list, nor does a line of a file that is not listed', async (t) => {
    const { page, files, indexOf, problems } = await openGardenComparison(shared, t);
    await page.setViewportSize({ width: 1440, height: 300 }); // so that there is something to scroll
    const same = files.find(({ status }) => status === 'same').path;
    const list = page.locator('.files');
    for (const path of [same, 'grows.txt']) {
      await list.evaluate((element, top) => { element.scrollTop = top; }, Math.max(0, indexOf(path) * 14 - 20));
      await clickRow(page, indexOf(path));
    }
    await list.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    const position = () => list.evaluate((element) => element.scrollTop);
    const end = await position();
    assert.ok(end > 0);
    const { x, y } = await field(page).boundingBox();
    await page.mouse.move(x + 20, y + 12);
    await page.mouse.down();
    await page.mouse.move(x + 90, y + 12, { steps: 4 });
    await page.mouse.up();
    assert.notEqual(await field(page).evaluate((text) => text.selectionEnd - text.selectionStart), 0);
    assert.equal(await position(), end);

    // Only differences: the identical file keeps its line, but has no row.
    await pickOption(page, 'różnice');
    const line = (await lines(page)).findIndex((text) => text.includes('identyczny'));
    assert.ok(line >= 0);
    await list.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    const before = await position();
    await clickLine(page, line);
    assert.equal(await position(), before);
    assert.equal(await page.locator('#pointed').count(), 0);
    assert.deepEqual(problems, []);
  });
});
