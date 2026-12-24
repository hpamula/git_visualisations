// What is picked and what is pointed at: the two squares before every row. The bars of files changed by the version
// that is pointed at turn white, and so do those of the versions of files that are pointed at or picked; marks over
// the scrollbars show where these are in the whole list.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  checkSquares, eventually, GUTTER, openGarden, openGardenComparison, paintedBefore, pickOption, pickView, pointAtNothing, readPixels, rowPlace,
  selectedShas, setUp, THEMES, together, touchedFiles, touchedVersions, versions, waitForFiles,
} from './browser.mjs';

const shared = setUp();

const WHITE = 'rgb(232, 232, 232)';


const differentIn = (repo) => new Map(repo.differences().map((differences, index) => [repo.commits[index].sha, differences.map(({ path }) => path)]));
const pointedText = (page) => page.locator('.pointed > :first-child').textContent();

async function pointAtFile(page, index, at = 300) {
  const { x, y } = await rowPlace(page, index);
  await page.mouse.move(x + at, y);
}

async function clickFile(page, index) {
  await pointAtFile(page, index);
  await page.mouse.down();
  await page.mouse.up();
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

// The height of bars from the default one: keys that lead there and the px from one bar to the next.
const HEIGHTS = [[['0'], 6], [Array(4).fill('-'), 2], [Array(28).fill('+'), 30]];

async function pressAll(page, keys) {
  for (const key of keys) await page.keyboard.press(key);
}

together('two squares before every row', () => {
  // `slots` is the number of bars that a row of a file has room for.
  const kinds = {
    'one version': { open: openGarden, selected: [0], slots: 1 },
    'two versions': { open: openGardenComparison, selected: [0, 3], slots: 2 },
    'two versions, by changes': { open: openGardenComparison, selected: [0, 3], slots: 4, order: 'często zmieniane' },
  };
  for (const theme of THEMES) for (const [kind, { open, selected, slots, order }] of Object.entries(kinds)) {
    test(`the first one is for what is picked, the second one for what is pointed at: ${theme}, ${kind}`, async (t) => {
      const { page, problems } = await open(shared, t, { theme });
      if (order) await pickOption(page, order);
      for (const index of [1, 3]) await clickFile(page, index);
      const rows = [0, 1, 2, 3];
      const check = async (heights, message, pointed = [2, 3]) => { // one that is only pointed at, one that is picked as well
        const checkBoth = (state, [file, version]) => checkSquares(page, {
          files: { rows, height: heights.file, picked: [1, 3], pointed: file },
          versions: { rows, height: heights.version, picked: selected, pointed: version },
        }, `${message}, ${state}`);
        for (const index of pointed) {
          await pointAtFile(page, index);
          await checkBoth('a file pointed at', [index, null]);
        }
        for (const index of pointed) {
          await versions(page).nth(index).hover();
          await checkBoth('a version pointed at', [null, index]);
        }
      };
      for (const [keys, height] of HEIGHTS) {
        await pressAll(page, keys);
        await check({ file: slots * height - 1, version: height - 1 }, `${height} px`, height === 6 ? [2, 3] : [3]);
      }
      await pickView(page, 'names');
      await check({ file: 'a file with a name', version: 'a version with a name' }, 'names');
      assert.deepEqual(problems, []);
    });
  }

  for (const view of ['bars', 'names']) test(`a click on the squares of a version adds it, and only then the first one is lit: ${view}`, async (t) => {
    const { mock, page } = await openGarden(shared, t, { view });
    const { x, y } = await versions(page).nth(2).boundingBox();
    const first = async () => {
      const { versions: [[[colour, left]]] } = await paintedBefore(page, { versions: [2] });
      return [colour, left < GUTTER.versions / 2];
    };
    await page.mouse.move(x + 14, y + 2);
    assert.deepEqual(await first(), [0x7d7d7d, true], 'it does not look picked before the click');
    await page.mouse.down();
    await page.mouse.up();
    await waitForFiles(page, '→');
    assert.deepEqual(await first(), [0xe8e8e8, true]);
    const shas = mock.repos.get('garden').versions().versions.map(({ sha }) => sha);
    assert.deepEqual(await selectedShas(page), [shas[0], shas[2]]);
  });
});

together('pointing changes only colours', () => {
  // Every row of both lists: its place, those of its bars and texts, and their colours.
  const look = (page) => page.evaluate(() => Object.fromEntries(['files', 'versions'].map((kind) => {
    const list = document.querySelector(`.${kind}`);
    const place = (element) => {
      const { left, top, width, height } = element.getBoundingClientRect();
      return [left, top, width, height];
    };
    const { scrollTop, scrollHeight, scrollWidth, clientHeight, clientWidth } = list;
    return [kind, {
      list: [...place(list), scrollTop, scrollHeight, scrollWidth, clientHeight, clientWidth],
      rows: [...list.querySelectorAll('.file, .version')].map((row) => {
        const bars = [...row.querySelectorAll('.part')];
        return {
          place: place(row),
          bars: bars.map(place),
          colours: bars.flatMap((bar) => ['', '::after'].map((box) => getComputedStyle(bar, box))
            .flatMap(({ content, backgroundColor }) => (content === 'none' ? [] : [backgroundColor]))), // with the right wall of a frame
          texts: [...row.querySelectorAll('.name, .name *, .subject, .details, .details *')].map((text) => {
            const { color, backgroundColor } = getComputedStyle(text);
            return [...place(text), color, backgroundColor];
          }),
        };
      }),
    }];
  })));

  const kinds = {
    'one version': { open: openGarden, order: 'foldery' },
    'one version, by changes': { open: openGarden, order: 'często zmieniane' },
    'two versions': { open: openGardenComparison, order: 'foldery' },
    'two versions, by changes': { open: openGardenComparison, order: 'często zmieniane' },
  };
  for (const [kind, { open, order }] of Object.entries(kinds)) test(`of the row and of what belongs to it, in both directions: ${kind}`, async (t) => {
    const { mock, page, files, problems } = await open(shared, t);
    await page.setViewportSize({ width: 1440, height: 1900 }); // room for all rows
    await page.locator('.version .part').first().waitFor({ state: 'attached' });
    const repo = mock.repos.get('garden');
    const changed = repo.commits.toReversed().map(({ sha }) => differentIn(repo).get(sha));
    await pickOption(page, order);
    // The files as they are listed now; hidden characters make no difference to those that are looked for here.
    const labels = await page.locator('.file').evaluateAll((rows) => rows.map((row) => row.ariaLabel.replace(/^[+−~] /, '')));
    const visible = ({ path }) => path.replace('\n', '↵').replace('\u0007', '<U+0007>').replace('\u202E', '<U+202E>').replace(/ +$/, (spaces) => '␣'.repeat(spaces.length));
    const paths = labels.map((label) => files.find((file) => label.startsWith(`${visible(file)}, `)).path);
    assert.equal(new Set(paths).size, files.length);

    const check = async (state) => {
      await pointAtNothing(page);
      const before = await look(page);
      const checkWhite = async (white, message) => {
        const expected = structuredClone(before);
        for (const [list, rows] of Object.entries(white)) {
          for (const index of rows) expected[list].rows[index].colours.fill(WHITE);
        }
        assert.deepEqual(await look(page), expected, `${state}, ${message}`);
      };
      for (const [index, list] of changed.entries()) {
        await versions(page).nth(index).hover();
        await checkWhite({ versions: [index], files: paths.flatMap((path, row) => (list.includes(path) ? [row] : [])) }, `version ${index}`);
      }
      for (const path of ['grows.txt', 'README.md', 'empty.txt', 'src/new.mjs']) {
        await pointAtFile(page, paths.indexOf(path));
        await checkWhite({ files: [paths.indexOf(path)], versions: changed.flatMap((list, row) => (list.includes(path) ? [row] : [])) }, path);
      }
      await pointAtNothing(page);
      assert.deepEqual(await look(page), before, 'and back');
      assert.ok(before.files.rows.every(({ colours }) => !colours.includes(WHITE)));
    };
    for (const [keys, height] of HEIGHTS.slice(0, 2)) {
      await pressAll(page, keys);
      await check(`${height} px`);
    }
    await pickView(page, 'names');
    await check('names');
    assert.deepEqual(problems, []);
  });
});

together('what a version changed', () => {
  test('with the mouse and with keys, in both views', async (t) => {
    const { mock, page, files, problems } = await openGarden(shared, t);
    const repo = mock.repos.get('garden');
    const changed = repo.commits.toReversed().map(({ sha }) => differentIn(repo).get(sha));
    const expected = changed.map((paths) => files.flatMap(({ path }, index) => (paths.includes(path) ? [index] : [])));
    assert.deepEqual(expected.map(({ length }) => length), [6, 0, 4, 8], 'a file that is gone, or only on the side, has no row');
    assert.deepEqual(await touchedFiles(page), []);
    for (const view of ['bars', 'names']) {
      await pickView(page, view);
      for (const [index, rows] of expected.entries()) {
        await versions(page).nth(index).hover();
        assert.deepEqual(await touchedFiles(page), rows, `${view}, version ${index}`);
      }
      await pointAtNothing(page);
      assert.deepEqual(await touchedFiles(page), []);
      await versions(page).nth(0).focus();
      for (const index of [1, 2, 3]) {
        await page.keyboard.press('ArrowDown');
        assert.deepEqual(await touchedFiles(page), expected[index]);
      }
      await page.locator('.files').focus();
      assert.deepEqual(await touchedFiles(page), []);
    }
    assert.deepEqual(problems, []);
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
    assert.deepEqual(await touchedFiles(page), [], 'the pointer is somewhere else');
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
    assert.deepEqual(await touchedVersions(page), []);
    for (const view of ['bars', 'names']) {
      await pickView(page, view);
      for (const [index, { path }] of files.entries()) {
        await pointAtFile(page, index);
        assert.deepEqual(await touchedVersions(page), versionsOf(path), `${view}, ${path}`);
      }
      await pointAtNothing(page);
      assert.deepEqual(await touchedVersions(page), []);
    }
    await pickView(page, 'bars');
    await page.locator('.files').focus();
    for (const { path } of files.slice(0, 5)) {
      await page.keyboard.press('ArrowDown');
      assert.deepEqual(await touchedVersions(page), versionsOf(path));
    }
    assert.deepEqual(problems, []);
  });

  test('of all picked files, for as long as none is pointed at', async (t) => {
    const { page, indexOf, problems } = await openGarden(shared, t);
    await clickFile(page, indexOf('README.md'));
    await clickFile(page, indexOf('not-downloaded.bin'));
    assert.deepEqual(await touchedVersions(page), [0], 'the one under the pointer');
    await pointAtNothing(page);
    assert.deepEqual(await touchedVersions(page), [0, 3], 'both');
    await pointAtFile(page, indexOf('src/new.mjs'));
    assert.deepEqual(await touchedVersions(page), [2]);
    await pointAtNothing(page);
    assert.deepEqual(await touchedVersions(page), [0, 3], 'and back');
    await pickView(page, 'names');
    await pickOption(page, 'największe');
    assert.deepEqual(await touchedVersions(page), [0, 3], 'in another view and order');
    // In a version without one of the files its commits still stand out.
    await versions(page).nth(3).click();
    await waitForFiles(page, 'Start');
    await pointAtNothing(page);
    assert.deepEqual(await touchedVersions(page), [0, 3]);
    await page.keyboard.press('Escape');
    assert.deepEqual(await touchedVersions(page), []);
    assert.deepEqual(problems, []);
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
    assert.deepEqual(await touchedFiles(page), []);
    assert.doesNotMatch(await pointedText(page), /zmienion/);
    await pointAtFile(page, indexOf('README.md'));
    assert.deepEqual(await touchedVersions(page), []);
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
    for (const option of ['nie', 'tak', 'największe', 'często zmieniane']) {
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
