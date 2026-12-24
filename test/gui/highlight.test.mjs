// A version that is pointed at lets the files it changed stand out, and files that are pointed at or picked let
// their versions stand out; marks over the scrollbars show where these are in the whole list.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  eventually, openGarden, openGardenComparison, pickOption, pointAtNothing, readPixels, rowPlace, setUp, together, versions, waitForFiles,
} from './browser.mjs';

const shared = setUp();

// Indexes of the rows that stand out, null when nothing does.
const touchedIn = (page, list, row) => page.locator(list).evaluate((element, selector) => {
  const indexes = [...element.querySelectorAll(selector)].flatMap((one, index) => (one.classList.contains('touched') ? [index] : []));
  return element.classList.contains('marking') ? indexes : indexes.length ? 'marked without a sign on the list' : null;
}, row);
const touchedFiles = (page) => touchedIn(page, '.files', '.file');
const touchedVersions = (page) => touchedIn(page, '.versions', '.version');

const differentIn = (repo) => new Map(repo.differences().map((differences, index) => [repo.commits[index].sha, differences.map(({ path }) => path)]));
const pointedText = (page) => page.locator('.pointed > :first-child').textContent();

async function pointAtFile(page, index, at = 300) {
  const { x, y } = await rowPlace(page, index);
  await page.mouse.move(x + at, y);
}

// Marks over the scrollbar of a list: their places, where they should be, and whether they are over the scrollbar.
const marksOf = (page, list) => page.locator(list).evaluate((element) => {
  const [rows, strip] = [element.querySelectorAll('.file, .version'), element.nextElementSibling];
  const { left, right, top, bottom, height } = element.getBoundingClientRect();
  const marks = [...strip.children].map((mark) => mark.getBoundingClientRect());
  const places = [...rows].flatMap((row, index) => (row.classList.contains('touched') ? [Math.round((index / rows.length) * (height - 2))] : []));
  return {
    marks: marks.map((mark) => mark.top - top),
    expected: element.scrollHeight > element.clientHeight ? [...new Set(places)] : [],
    isInPlace: marks.every((mark) => mark.right === right && mark.left === right - 10 && mark.left > left && mark.top >= top && mark.bottom <= bottom && mark.height === 2),
  };
});

together('what a version changed', () => {
  test('with the mouse and with keys, in both views', async (t) => {
    const { mock, page, files, problems } = await openGarden(shared, t);
    const repo = mock.repos.get('garden');
    const changed = repo.commits.toReversed().map(({ sha }) => differentIn(repo).get(sha));
    const expected = changed.map((paths) => files.flatMap(({ path }, index) => (paths.includes(path) ? [index] : [])));
    assert.deepEqual(expected.map(({ length }) => length), [6, 0, 4, 8], 'a file that is gone, or only on the side, has no row');
    assert.equal(await touchedFiles(page), null);
    for (const view of ['paski', 'nazwy']) {
      await pickOption(page, view);
      for (const [index, rows] of expected.entries()) {
        await versions(page).nth(index).hover();
        assert.deepEqual(await touchedFiles(page), rows, `${view}, version ${index}`);
      }
      await pointAtNothing(page);
      assert.equal(await touchedFiles(page), null);
      await versions(page).nth(0).focus();
      for (const index of [1, 2, 3]) {
        await page.keyboard.press('ArrowDown');
        assert.deepEqual(await touchedFiles(page), expected[index]);
      }
      await page.locator('.files').focus();
      assert.equal(await touchedFiles(page), null);
    }
    assert.deepEqual(problems, []);
  });

  test('other files step back: bars get thinner, frames and names lose their colours', async (t) => {
    const { page, indexOf } = await openGarden(shared, t);
    const [touched, other, empty] = [indexOf('grows.txt'), indexOf('README.md'), indexOf('src/index.mjs')];
    const look = () => page.locator('.file').evaluateAll((rows, indexes) => indexes.map((index) => {
      const row = rows[index];
      const part = row.querySelector('.part');
      const [box, place] = [row, part].map((element) => element.getBoundingClientRect());
      const name = row.querySelector('.name');
      return [place.top - box.top, place.height, getComputedStyle(part).backgroundColor, name && getComputedStyle(name).color];
    }), [touched, other, empty]);
    const [accent, ext2, muted, fg] = ['rgb(77, 163, 255)', 'rgb(220, 203, 20)', 'rgb(125, 125, 125)', 'rgb(232, 232, 232)'];
    const bars = [[0, 5, accent, null], [0, 5, muted, null], [0, 5, ext2, null]];
    assert.deepEqual(await look(), bars);
    await versions(page).nth(2).hover();
    assert.deepEqual(await look(), [bars[0], [1.5, 2, muted, null], [1.5, 2, ext2, null]], 'a thin bar in the middle, with its colour');
    await pointAtNothing(page);
    assert.deepEqual(await look(), bars);
    await pickOption(page, 'nazwy');
    const frames = [[0, 20, accent, fg], [0, 20, muted, fg], [0, 20, ext2, fg]];
    assert.deepEqual(await look(), frames);
    await versions(page).nth(2).hover();
    assert.deepEqual(await look(), [frames[0], [0, 20, muted, muted], [0, 20, muted, muted]]);
  });

  test('in a comparison, files of both versions, also those that are gone', async (t) => {
    const { page, files, indexOf, problems } = await openGardenComparison(shared, t);
    await versions(page).nth(2).hover();
    const changed = ['old.txt', 'grows.txt', 'shrinks.txt', 'rewritten.txt', 'src/new.mjs'].map(indexOf).sort((a, b) => a - b);
    assert.deepEqual(await touchedFiles(page), changed);
    await pickOption(page, 'różnice');
    await versions(page).nth(3).hover();
    const listed = files.filter(({ status }) => status !== 'same');
    const start = ['old.txt', 'grows.txt', 'shrinks.txt', 'rewritten.txt'];
    assert.deepEqual(await touchedFiles(page), listed.flatMap(({ path }, index) => (start.includes(path) ? [index] : [])), 'as many as are listed');
    assert.deepEqual(problems, []);
  });

  test('it stays while the version is opened, and follows the new list', async (t) => {
    const { mock, page, problems } = await openGarden(shared, t);
    await versions(page).nth(3).hover();
    await versions(page).nth(3).click();
    await waitForFiles(page, 'Start');
    assert.equal((await touchedFiles(page)).length, 9, 'all files are from this version');
    await pickOption(page, 'największe');
    assert.equal(await touchedFiles(page), null, 'the pointer is somewhere else');
    const repo = mock.repos.get('garden');
    await versions(page).nth(2).hover();
    const largest = repo.files(repo.commits[0].sha).files.toSorted((a, b) => b.size - a.size).map(({ path }) => path);
    const changed = ['old.txt', 'grows.txt', 'shrinks.txt', 'rewritten.txt'].map((path) => largest.indexOf(path)).sort((a, b) => a - b);
    assert.deepEqual(await touchedFiles(page), changed);
    assert.deepEqual(problems, []);
  });
});

together('the versions of a file', () => {
  test('pointed at with the mouse and with keys, in both views', async (t) => {
    const { mock, page, files, problems } = await openGarden(shared, t);
    const repo = mock.repos.get('garden');
    const list = repo.commits.toReversed().map(({ sha }) => differentIn(repo).get(sha));
    const versionsOf = (path) => list.flatMap((paths, index) => (paths.includes(path) ? [index] : []));
    assert.deepEqual(versionsOf('grows.txt'), [2, 3]);
    assert.equal(await touchedVersions(page), null);
    for (const view of ['paski', 'nazwy']) {
      await pickOption(page, view);
      for (const [index, { path }] of files.entries()) {
        await pointAtFile(page, index);
        assert.deepEqual(await touchedVersions(page), versionsOf(path), `${view}, ${path}`);
      }
      await pointAtNothing(page);
      assert.equal(await touchedVersions(page), null);
    }
    await pickOption(page, 'paski');
    await page.locator('.files').focus();
    for (const { path } of files.slice(0, 5)) {
      await page.keyboard.press('ArrowDown');
      assert.deepEqual(await touchedVersions(page), versionsOf(path));
    }
    assert.deepEqual(problems, []);
  });

  test('of all picked files, for as long as none is pointed at', async (t) => {
    const { page, indexOf, problems } = await openGarden(shared, t);
    const click = async (path) => {
      const { x, y } = await rowPlace(page, indexOf(path));
      await page.mouse.click(x + 300, y);
    };
    await click('README.md');
    await click('not-downloaded.bin');
    assert.deepEqual(await touchedVersions(page), [0], 'the one under the pointer');
    await pointAtNothing(page);
    assert.deepEqual(await touchedVersions(page), [0, 3], 'both');
    await pointAtFile(page, indexOf('src/new.mjs'));
    assert.deepEqual(await touchedVersions(page), [2]);
    await pointAtNothing(page);
    assert.deepEqual(await touchedVersions(page), [0, 3], 'and back');
    await pickOption(page, 'nazwy');
    await pickOption(page, 'największe');
    assert.deepEqual(await touchedVersions(page), [0, 3], 'in another view and order');
    // In a version without one of the files its commits still stand out.
    await versions(page).nth(3).click();
    await waitForFiles(page, 'Start');
    await pointAtNothing(page);
    assert.deepEqual(await touchedVersions(page), [0, 3]);
    await page.keyboard.press('Escape');
    assert.equal(await touchedVersions(page), null);
    assert.deepEqual(problems, []);
  });

  test('other versions step back in both views', async (t) => {
    const { page, indexOf } = await openGarden(shared, t);
    await page.locator('.version .part').first().waitFor({ state: 'attached' });
    const look = () => versions(page).evaluateAll((rows) => rows.slice(1, 4).map((row) => {
      const [box, bar] = [row.querySelector('.total'), row.querySelector('.part')].map((element) => element.getBoundingClientRect());
      return [bar.top - box.top, bar.height, getComputedStyle(row.querySelector('.subject')).color];
    }));
    const [fg, muted] = ['rgb(232, 232, 232)', 'rgb(125, 125, 125)'];
    assert.deepEqual(await look(), Array(3).fill([0, 5, fg]));
    await pointAtFile(page, indexOf('grows.txt'));
    assert.deepEqual(await look(), [[1.5, 2, muted], [0, 5, fg], [0, 5, fg]]);
    await pickOption(page, 'nazwy');
    await pointAtFile(page, indexOf('src/new.mjs'));
    assert.deepEqual((await look()).map(([, height, colour]) => [height > 2, colour]), [[false, muted], [true, fg], [false, muted]]);
  });

  test('new commits join them after a refresh', async (t) => {
    const { mock, page, problems } = await shared.open(t, { address: '#repo=garden' });
    await waitForFiles(page, 'Hostile');
    await page.locator('.refresh span').filter({ hasText: /^stan z/ }).waitFor();
    await pointAtFile(page, 4);
    await page.mouse.down();
    await page.mouse.up();
    await pointAtNothing(page);
    assert.equal(await page.locator('.selection textarea').inputValue(), 'README.md  1000 B');
    assert.deepEqual(await touchedVersions(page), [3]);
    mock.repos.get('garden').commitUpstream('Water it', { 'README.md': 1200 });
    mock.repos.get('garden').commitUpstream('Something else', { 'grows.txt': 1200 });
    await page.getByText('odśwież', { exact: true }).evaluate((button) => button.click());
    await waitForFiles(page, 'Something else');
    await eventually(() => touchedVersions(page), [1, 5]);
    assert.deepEqual(problems, []);
  });

  test('without the history nothing stands out, and everything else works', async (t) => {
    const { mock, page, indexOf, problems } = await openGarden(shared, t, {
      prepare: (server) => { server.failRefresh = true; server.fail('/history', 500, 'internal'); },
    });
    await versions(page).nth(2).hover();
    assert.equal(await touchedFiles(page), null);
    assert.doesNotMatch(await pointedText(page), /zmienion/);
    await pointAtFile(page, indexOf('README.md'));
    assert.equal(await touchedVersions(page), null);
    mock.fail('/history');
    mock.failRefresh = false;
    await page.getByText('odśwież', { exact: true }).evaluate((button) => button.click());
    await eventually(() => touchedVersions(page), [3], 'as soon as it is there');
    assert.deepEqual(problems, []);
  });
});

together('marks over the scrollbar', () => {
  test('of files, in both views and every order', async (t) => {
    const { mock, page, problems } = await shared.open(t, { prepare: (server) => { server.failRefresh = true; } });
    await waitForFiles(page, /./);
    const repo = mock.repos.get('landscape');
    const list = repo.versions().versions;
    const changed = differentIn(repo);
    const index = list.findIndex(({ sha }) => changed.get(sha).length === 6);
    assert.deepEqual((await marksOf(page, '.files')).marks, []);
    for (const option of ['paski', 'nazwy', 'największe', 'często zmieniane']) {
      await pickOption(page, option);
      assert.deepEqual((await marksOf(page, '.files')).marks, []);
      await versions(page).nth(index).hover();
      const { marks, expected, isInPlace } = await marksOf(page, '.files');
      assert.ok(marks.length >= 3, `${marks}`);
      assert.deepEqual(marks, expected, option);
      assert.ok(isInPlace);
    }
    await pointAtNothing(page);
    assert.deepEqual((await marksOf(page, '.files')).marks, []);
    assert.deepEqual(problems, []);
  });

  test('of versions, painted over the scrollbar, which still works', async (t) => {
    const { mock, page, problems } = await shared.open(t, { prepare: (server) => { server.failRefresh = true; } });
    const repo = mock.repos.get('landscape');
    await waitForFiles(page, repo.find(repo.head).subject);
    const { files } = repo.files(repo.head);
    const changed = [...differentIn(repo).values()];
    const often = files.findIndex(({ path }) => changed.filter((paths) => paths.includes(path)).length >= 5);
    await page.locator('.files').evaluate((list, top) => { list.scrollTop = top; }, Math.max(0, often * 6 - 100));
    await pointAtFile(page, often);
    await page.mouse.down();
    await page.mouse.up();
    await pointAtNothing(page);
    const { marks, expected, isInPlace } = await marksOf(page, '.versions');
    assert.ok(marks.length >= 5, `${marks}`);
    assert.deepEqual(marks, expected);
    assert.ok(isInPlace);
    const box = await page.locator('.versions').boundingBox();
    const { pixels } = await readPixels(page, { x: box.x + box.width - 10, y: box.y + marks[1], width: 10, height: 2 });
    assert.deepEqual([...pixels], Array(20).fill(0xe8e8e8));

    // A mark is not in the way of the scrollbar below it.
    await page.mouse.click(box.x + box.width - 5, box.y + marks.at(-1) + 1);
    await page.waitForFunction(() => document.querySelector('.versions').scrollTop > 100);
    assert.deepEqual((await marksOf(page, '.versions')).marks, marks, 'scrolling does not move them');
    assert.deepEqual(problems, []);
  });

  test('a list that fits needs none', async (t) => {
    const { page } = await openGarden(shared, t);
    await versions(page).nth(2).hover();
    assert.equal((await touchedFiles(page)).length, 4);
    assert.deepEqual((await marksOf(page, '.files')).marks, []);
    await pointAtFile(page, 2);
    assert.equal((await touchedVersions(page)).length, 2);
    assert.deepEqual((await marksOf(page, '.versions')).marks, []);
  });
});
