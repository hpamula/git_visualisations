// What is picked and what is pointed at. Picked files have the first square lit, and commits that changed any of them a
// white bar. Pointing lights only second squares: of the row itself and of all that has to do with it in the other list.
// Marks over the scrollbars show where these rows are: in the left half for what is picked, in the right one for what is
// pointed at.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeRepo } from '../support/mock-server.mjs';
import {
  checkMarks, checkSquares, COLOURS, eventually, GUTTER, litRows, nextFrame, openGarden, openGardenComparison, paintedBefore, pickOption, pickView, pixel,
  pointAtNothing, readPixels, rgb, rowPlace, selectedShas, setUp, THEMES, together, touchedVersions, versions, waitForFiles,
} from './browser.mjs';

const shared = setUp();

const WHITE = rgb(COLOURS.dark.fg);

const pointedText = (page) => page.locator('.pointed > :first-child').textContent();
const versionBars = (page) => page.locator('.version .part').first().waitFor({ state: 'attached' });

async function pointAtFile(page, index, at = 300) {
  const { x, y } = await rowPlace(page, index);
  await page.mouse.move(x + at, y);
}

async function clickFile(page, index) {
  await pointAtFile(page, index);
  await page.mouse.down();
  await page.mouse.up();
}

// The files as they are listed now, and what belongs together, as indexes of rows: `filesOf` a version, and `versionsOf`
// files, given by their paths.
async function relationsIn(page, repo) {
  const differences = repo.differences();
  const changed = repo.commits.map((_, index) => differences[index].map(({ path }) => path)).reverse(); // the newest first
  const labels = await page.locator('.file').evaluateAll((rows) => rows.map((row) => row.ariaLabel.replace(/^[+−~] /, '')));
  // Hidden characters make no difference to those that are looked for here.
  const visible = (path) => path.replace('\n', '↵').replace('\u0007', '<U+0007>').replace('\u202E', '<U+202E>')
    .replace(/ +$/, (spaces) => '␣'.repeat(spaces.length));
  const all = new Map([...new Set(changed.flat())].map((path) => [visible(path), path]));
  const paths = labels.map((label) => all.get(label.replace(/, (?:[\d.]+ [KM]?B|brak treści)(?:,| →| {2}|$).*$/, '')));
  assert.equal(new Set(paths).size, labels.length);
  assert.ok(!paths.includes(undefined));
  return {
    paths,
    filesOf: (version) => paths.flatMap((path, row) => (changed[version].includes(path) ? [row] : [])),
    versionsOf: (...some) => changed.flatMap((own, version) => (some.some((path) => own.includes(path)) ? [version] : [])),
  };
}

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
    test(`the first one is for what is picked, the second one for what is pointed at and what belongs to it: ${theme}, ${kind}`, async (t) => {
      const { mock, page, problems } = await open(shared, t, { theme });
      if (order) await pickOption(page, order);
      const { paths, filesOf, versionsOf } = await relationsIn(page, mock.repos.get('garden'));
      for (const index of [1, 3]) await clickFile(page, index);
      const rows = [0, 1, 2, 3];
      const check = async (heights, message, pointed = [2, 3]) => { // one that is only pointed at, one that is picked as well
        const checkBoth = (state, files, others) => checkSquares(page, {
          files: { rows, height: heights.file, picked: [1, 3], lit: files },
          versions: { rows, height: heights.version, picked: selected, lit: others },
        }, `${message}, ${state}`);
        for (const index of pointed) {
          await pointAtFile(page, index);
          await checkBoth('a file pointed at', [index], versionsOf(paths[index]));
        }
        for (const index of pointed) {
          await versions(page).nth(index).hover();
          await checkBoth('a version pointed at', filesOf(index), [index]);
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

  for (const view of ['bars', 'names']) test(`a click on the squares of a version adds it, and only then the first one is white: ${view}`, async (t) => {
    const { mock, page } = await openGarden(shared, t, { view });
    const { x, y } = await versions(page).nth(2).boundingBox();
    const { fg, muted, accent } = COLOURS.dark;
    const first = async () => {
      const { versions: [found] } = await paintedBefore(page, { versions: [2] });
      const [[colour, left]] = found.sort((a, b) => a[1] - b[1]);
      assert.ok(left < GUTTER.versions / 2);
      return colour;
    };
    await page.mouse.move(x + 200, y + 2);
    assert.equal(await first(), pixel(muted));
    await page.mouse.move(x + 14, y + 2);
    assert.equal(await first(), pixel(accent), 'it can be clicked, but does not look picked before that');
    await page.mouse.down();
    await page.mouse.up();
    await waitForFiles(page, '→');
    assert.equal(await first(), pixel(fg));
    const shas = mock.repos.get('garden').versions().versions.map(({ sha }) => sha);
    assert.deepEqual(await selectedShas(page), [shas[0], shas[2]]);
  });
});

together('pointing lights only second squares', () => {
  // Every row of both lists: its place, those of its bars and texts, their colours, and the first square.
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
        const square = getComputedStyle(row.querySelector('.check') ?? row, '::before');
        return {
          place: place(row),
          square: ['left', 'top', 'width', 'height', 'backgroundColor'].map((name) => square[name]),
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
  for (const [kind, { open, order }] of Object.entries(kinds)) test(`in both directions, with and without picked files: ${kind}`, async (t) => {
    const { mock, page, problems } = await open(shared, t);
    await page.setViewportSize({ width: 1440, height: 1900 }); // room for all rows
    await versionBars(page);
    await pickOption(page, order);
    const { paths, filesOf, versionsOf } = await relationsIn(page, mock.repos.get('garden'));

    const check = async (state, picked) => {
      await pointAtNothing(page);
      const white = versionsOf(...picked);
      assert.deepEqual(await touchedVersions(page), white, state);
      const before = await look(page);
      assert.ok(before.files.rows.every(({ colours }) => !colours.includes(WHITE)), 'bars of files are never white');
      const checkLit = async (files, others, message) => {
        assert.deepEqual([await litRows(page, 'files'), await litRows(page, 'versions')], [files, others], `${state}, ${message}`);
        assert.deepEqual(await look(page), before, `${state}, ${message}: nothing else changes`);
      };
      for (const index of [0, 1, 2, 3]) {
        await versions(page).nth(index).hover();
        await checkLit(filesOf(index), [index], `version ${index}`);
      }
      for (const path of ['grows.txt', 'README.md', 'empty.txt', 'src/new.mjs']) {
        await pointAtFile(page, paths.indexOf(path));
        await checkLit([paths.indexOf(path)], versionsOf(path), path);
      }
      await pointAtNothing(page);
      await checkLit([], [], 'and back');
    };
    for (const picked of [[], ['grows.txt', 'empty.txt']]) { // the first one has two commits, the other one has no bar
      for (const path of picked) await clickFile(page, paths.indexOf(path));
      for (const [keys, height] of HEIGHTS.slice(0, 2)) {
        await pressAll(page, keys);
        await check(`${height} px, ${picked}`, picked);
      }
      await pickView(page, 'names');
      await check(`names, ${picked}`, picked);
      await pickView(page, 'bars');
    }
    assert.deepEqual(problems, []);
  });
});

together('what a version changed', () => {
  test('with the mouse and with keys, in both views', async (t) => {
    const { mock, page, problems } = await openGarden(shared, t);
    const { filesOf } = await relationsIn(page, mock.repos.get('garden'));
    const expected = [0, 1, 2, 3].map(filesOf);
    assert.deepEqual(expected.map(({ length }) => length), [6, 0, 4, 8], 'a file that is gone, or only on the side, has no row');
    assert.deepEqual(await litRows(page, 'files'), []);
    for (const view of ['bars', 'names']) {
      await pickView(page, view);
      for (const [index, rows] of expected.entries()) {
        await versions(page).nth(index).hover();
        assert.deepEqual(await litRows(page, 'files'), rows, `${view}, version ${index}`);
      }
      await pointAtNothing(page);
      assert.deepEqual(await litRows(page, 'files'), []);
      await versions(page).nth(0).focus();
      for (const index of [1, 2, 3]) {
        await page.keyboard.press('ArrowDown');
        assert.deepEqual(await litRows(page, 'files'), expected[index]);
      }
      await page.locator('.files').focus();
      assert.deepEqual([await litRows(page, 'files'), await litRows(page, 'versions')], [[0], [0]], 'only what belongs to the file with the focus');
    }
    assert.deepEqual(problems, []);
  });

  test('in a comparison, files of both versions, also those that are gone', async (t) => {
    const { page, files, indexOf, problems } = await openGardenComparison(shared, t);
    await versions(page).nth(2).hover();
    const changed = ['old.txt', 'grows.txt', 'shrinks.txt', 'rewritten.txt', 'src/new.mjs'].map(indexOf).sort((a, b) => a - b);
    assert.deepEqual(await litRows(page, 'files'), changed);
    await pickOption(page, 'różnice');
    await versions(page).nth(3).hover();
    const listed = files.filter(({ status }) => status !== 'same');
    const start = ['old.txt', 'grows.txt', 'shrinks.txt', 'rewritten.txt'];
    assert.deepEqual(await litRows(page, 'files'), listed.flatMap(({ path }, index) => (start.includes(path) ? [index] : [])), 'as many as are listed');
    assert.deepEqual(problems, []);
  });

  test('it stays while the version is opened, and follows the new list', async (t) => {
    const { mock, page, problems } = await openGarden(shared, t);
    await versions(page).nth(3).hover();
    await versions(page).nth(3).click();
    await waitForFiles(page, 'Start');
    assert.equal((await litRows(page, 'files')).length, 9, 'all files are from this version');
    await pickOption(page, 'największe');
    assert.deepEqual(await litRows(page, 'files'), [], 'the pointer is somewhere else');
    const repo = mock.repos.get('garden');
    await versions(page).nth(2).hover();
    const largest = repo.files(repo.commits[0].sha).files.toSorted((a, b) => b.size - a.size).map(({ path }) => path);
    const changed = ['old.txt', 'grows.txt', 'shrinks.txt', 'rewritten.txt'].map((path) => largest.indexOf(path)).sort((a, b) => a - b);
    assert.deepEqual(await litRows(page, 'files'), changed);
    assert.deepEqual(problems, []);
  });
});

together('the versions of a file', () => {
  test('pointed at with the mouse and with keys, in both views', async (t) => {
    const { mock, page, files, problems } = await openGarden(shared, t);
    const { versionsOf } = await relationsIn(page, mock.repos.get('garden'));
    assert.deepEqual(versionsOf('grows.txt'), [2, 3]);
    assert.deepEqual(await litRows(page, 'versions'), []);
    for (const view of ['bars', 'names']) {
      await pickView(page, view);
      for (const [index, { path }] of files.entries()) {
        await pointAtFile(page, index);
        assert.deepEqual(await litRows(page, 'versions'), versionsOf(path), `${view}, ${path}`);
      }
      await pointAtNothing(page);
      assert.deepEqual(await litRows(page, 'versions'), []);
    }
    await pickView(page, 'bars');
    await page.locator('.files').focus();
    for (const { path } of files.slice(0, 5)) {
      await page.keyboard.press('ArrowDown');
      assert.deepEqual(await litRows(page, 'versions'), versionsOf(path));
    }
    assert.deepEqual(await touchedVersions(page), [], 'no file is picked');
    assert.deepEqual(problems, []);
  });

  test('new commits join those of a picked file after a refresh', async (t) => {
    const { mock, page, problems } = await shared.open(t, { address: '#repo=garden' });
    await waitForFiles(page, 'Hostile');
    await page.locator('.refresh span').filter({ hasText: /^stan z/ }).waitFor();
    await clickFile(page, 4);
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
    assert.deepEqual([await litRows(page, 'files'), await litRows(page, 'versions')], [[], [2]]);
    assert.doesNotMatch(await pointedText(page), /zmienion/);
    await clickFile(page, indexOf('README.md'));
    assert.deepEqual([await litRows(page, 'files'), await litRows(page, 'versions')], [[indexOf('README.md')], []]);
    assert.deepEqual(await touchedVersions(page), []);
    mock.fail('/history');
    mock.failRefresh = false;
    await page.getByText('odśwież', { exact: true }).evaluate((button) => button.click());
    await eventually(() => litRows(page, 'versions'), [3], 'as soon as it is there');
    assert.deepEqual(await touchedVersions(page), [3]);
    assert.deepEqual(problems, []);
  });
});

// Sixty commits that change five files in turn; the last twenty come after one of the files was deleted.
function addOrchard(server) {
  const repo = new FakeRepo('orchard');
  server.repos.set('orchard', repo);
  const names = ['apple.txt', 'cherry.txt', 'fig.mjs', 'plum.css', 'jam/pear.txt'];
  repo.commit('Plant the trees', Object.fromEntries(names.map((name, index) => [name, 1000 * (index + 1)])));
  for (let i = 1; i < 60; i += 1) {
    const name = names[i % names.length];
    repo.commit(`Day ${i}`, i === 40 ? { 'cherry.txt': null } : { [name === 'cherry.txt' && i > 40 ? 'apple.txt' : name]: 2000 + i });
  }
  return repo;
}

together('what is picked stands out for as long as it is picked', () => {
  // Pointing at a picked file and at another one, at a commit that changed a picked file and at one that did not.
  for (const view of ['bars', 'names']) test(`whatever is pointed at, with the mouse and with keys: ${view}`, async (t) => {
    const { mock, page, problems } = await shared.open(t, { view, prepare: (server) => { server.failRefresh = true; } });
    const repo = mock.repos.get('landscape');
    await waitForFiles(page, repo.find(repo.head).subject);
    await page.getByText('nie udało się odświeżyć').waitFor();
    await versionBars(page);
    const { paths, filesOf, versionsOf } = await relationsIn(page, repo);
    // Those that changed most often of the ones at the top of the list.
    const [first, second, other] = [...Array(20).keys()].sort((a, b) => versionsOf(paths[b]).length - versionsOf(paths[a]).length);
    for (const index of [first, second]) await clickFile(page, index);
    const white = versionsOf(paths[first], paths[second]);
    const [own, foreign] = white.filter((index) => !white.includes(index + 1)).map((index) => [index, index + 1])[0];
    assert.ok(white.length > 5 && versionsOf(paths[other]).length > 1);

    const check = async (message, { file, version } = {}) => {
      const [files, others] = file !== undefined ? [[file], versionsOf(paths[file])] : version !== undefined ? [filesOf(version), [version]] : [[], []];
      assert.deepEqual(await touchedVersions(page), white, message);
      assert.deepEqual([await litRows(page, 'files'), await litRows(page, 'versions')], [files, others], message);
      await checkMarks(page, 'versions', { picked: white, pointed: file === undefined ? [] : others }, message);
      await checkMarks(page, 'files', { picked: [first, second].toSorted((a, b) => a - b), pointed: version === undefined ? [] : files }, message);
    };
    const picture = async () => {
      await nextFrame(page);
      return page.screenshot();
    };
    await versions(page).nth(own).evaluate((row) => row.scrollIntoView({ block: 'center' }));
    await pointAtNothing(page);
    await check('nothing pointed at');
    const before = await picture();

    for (const index of [first, other]) {
      await pointAtFile(page, index);
      await check(`file ${index}`, { file: index });
    }
    for (const index of [own, foreign]) {
      await versions(page).nth(index).hover();
      await check(`version ${index}`, { version: index });
    }
    await pointAtNothing(page);
    await check('the pointer has left');
    assert.ok(before.equals(await picture()), 'no trace is left');

    const pointed = () => page.locator('.file').evaluateAll((rows) => rows.findIndex((row) => row.id === 'pointed'));
    await page.locator('.files').focus();
    await page.keyboard.press('Home');
    for (let index = 0; index <= Math.max(first, other); index += 1) {
      assert.equal(await pointed(), index);
      if (index === first || index === other) await check(`file ${index}, with keys`, { file: index });
      await page.keyboard.press('ArrowDown');
    }
    await versions(page).nth(own).focus();
    await check(`version ${own}, with keys`, { version: own });
    await page.keyboard.press('ArrowDown');
    await check(`version ${foreign}, with keys`, { version: foreign });
    await page.evaluate(() => document.activeElement.blur());
    await check('the focus has left');
    assert.ok(before.equals(await picture()), 'no trace is left after keys');
    assert.deepEqual(problems, []);
  });

  test('another version, view, order or repository, news, Escape and a new session: both lists agree with what is picked', async (t) => {
    const { mock, page, problems } = await shared.open(t, { address: '#repo=orchard', prepare: addOrchard });
    const repo = mock.repos.get('orchard');
    const refreshed = () => page.locator('.refresh span').filter({ hasText: /^stan z/ }).waitFor();
    await waitForFiles(page, 'Day 59');
    await refreshed();
    await page.setViewportSize({ width: 1440, height: 400 }); // too low for all versions
    const picked = new Set();
    // Files that are not picked yet are added with a click, the others are taken away with Ctrl.
    const toggle = async (...names) => {
      for (const name of names) {
        const { paths } = await relationsIn(page, repo);
        const isPicked = picked.has(name);
        if (isPicked) await page.keyboard.down('Control');
        await clickFile(page, paths.indexOf(name));
        if (isPicked) await page.keyboard.up('Control');
        if (!picked.delete(name)) picked.add(name);
      }
    };
    // A click on a version picks the files that it changed, too.
    const openVersion = async (index, subject) => {
      await versions(page).nth(index).click();
      await waitForFiles(page, subject);
      const { sha } = repo.versions().versions[index];
      for (const { path } of repo.differences()[repo.commits.findIndex((commit) => commit.sha === sha)]) picked.add(path);
    };
    const firstSquares = () => page.locator('.file').evaluateAll((rows, white) => (
      rows.flatMap((row, index) => (getComputedStyle(row, '::before').backgroundColor === white ? [index] : []))), WHITE);
    const check = async (message, from = repo) => {
      await pointAtNothing(page);
      const { paths, versionsOf } = await relationsIn(page, from);
      const white = versionsOf(...picked);
      await eventually(() => touchedVersions(page), white, `${message}: white bars`);
      assert.deepEqual(await firstSquares(), paths.flatMap((path, index) => (picked.has(path) ? [index] : [])), `${message}: first squares`);
      assert.deepEqual([await litRows(page, 'files'), await litRows(page, 'versions')], [[], []], `${message}: second squares`);
      await checkMarks(page, 'versions', { picked: white }, message);
      await checkMarks(page, 'files', { picked: paths.flatMap((path, index) => (picked.has(path) ? [index] : [])) }, message);
      return white.length;
    };

    await toggle('apple.txt', 'plum.css');
    const two = await check('two files');
    assert.ok(two > 20);
    await openVersion(30, 'Day 29');
    assert.deepEqual([...picked], ['apple.txt', 'plum.css', 'jam/pear.txt']);
    const three = await check('an older version, with the file that it changed');
    await toggle('cherry.txt');
    const four = await check('and with one more file');
    assert.ok(two < three && three < four);
    await openVersion(0, 'Day 59');
    assert.equal(await page.locator('.file').count(), 4);
    assert.equal(await check('a version without it'), four, 'its commits are still white');
    await versions(page).nth(30).locator('.check').click();
    await waitForFiles(page, '→');
    await check('two versions');
    for (const option of ['wszystkie', 'tak', 'największe', 'często zmieniane', 'liniowa', 'nie', 'różnice']) {
      await pickOption(page, option);
      assert.equal(await check(option), four);
    }
    await page.goBack();
    await waitForFiles(page, 'Day 59');
    await check('back to one version');
    await toggle('plum.css');
    assert.ok(await check('one file less') < four);
    for (const key of ['+', '+', '0']) {
      await page.keyboard.press(key);
      await check(`after ${key}`);
    }

    repo.commitUpstream('News about apples', { 'apple.txt': 5000 });
    repo.commitUpstream('News about figs', { 'fig.mjs': 5000 });
    await page.getByText('odśwież', { exact: true }).click();
    await waitForFiles(page, 'News about figs');
    await check('news');
    // In another session as well, for the place is the same.
    mock.logOut();
    await versions(page).nth(1).click(); // it changed only apple.txt, which is picked already
    await page.locator('main input').fill(mock.password);
    await page.locator('main input').press('Enter');
    await waitForFiles(page, 'News about apples');
    await versionBars(page);
    await check('a new session');

    await page.locator('.repos').getByText('garden').click();
    await waitForFiles(page, 'Hostile');
    picked.clear();
    assert.equal(await check('another repository', mock.repos.get('garden')), 0);
    await page.locator('.repos').getByText('orchard').click();
    await waitForFiles(page, 'News about figs');
    assert.equal(await check('and back'), 0);
    await toggle('fig.mjs', 'apple.txt');
    assert.ok(await check('picked again') > 20);
    await page.keyboard.press('Escape');
    picked.clear();
    assert.equal(await check('Escape'), 0);
    await toggle('jam/pear.txt');
    await check('and one file after that');
    await page.locator('.selection').getByText('wyczyść').click();
    picked.clear();
    assert.equal(await check('„wyczyść”'), 0);
    assert.deepEqual(problems, []);
  });
});

together('marks over the scrollbar', () => {
  test('of files, in both views and every order', async (t) => {
    const { mock, page, problems } = await shared.open(t, { prepare: (server) => { server.failRefresh = true; } });
    await waitForFiles(page, /./);
    const repo = mock.repos.get('landscape');
    const index = repo.differences().reverse().findIndex((files) => files.length === 6);
    for (const option of ['nie', 'tak', 'największe', 'często zmieniane']) {
      await pickOption(page, option);
      await checkMarks(page, 'files', {}, option);
      await versions(page).nth(index).hover();
      const { filesOf } = await relationsIn(page, repo);
      assert.ok(filesOf(index).length >= 3);
      await checkMarks(page, 'files', { pointed: filesOf(index) }, option);
    }
    await pointAtNothing(page);
    await checkMarks(page, 'files', {});
    assert.deepEqual(problems, []);
  });

  test('of versions, painted over the scrollbar, which still works', async (t) => {
    const { mock, page, problems } = await shared.open(t, { prepare: (server) => { server.failRefresh = true; } });
    const repo = mock.repos.get('landscape');
    await waitForFiles(page, repo.find(repo.head).subject);
    const { paths, versionsOf } = await relationsIn(page, repo);
    const [often, other] = paths.map((path, index) => [index, versionsOf(path).length]).filter(([, count]) => count >= 5).map(([index]) => index);
    const list = page.locator('.versions');
    const box = await list.boundingBox();
    // Each half of the strip line by line, and the room between them: whether it is white.
    const painted = async () => {
      const { width, pixels } = await readPixels(page, { x: box.x + box.width - 10, y: box.y, width: 10, height: box.height });
      const white = (from, to) => Array.from({ length: box.height }, (_, line) => (
        [...pixels.subarray(line * width + from, line * width + to)].map((colour) => colour === pixel(COLOURS.dark.fg))));
      return [white(0, 4), white(4, 6), white(6, 10)];
    };
    const linesOf = (rows) => new Set(rows.flatMap((index) => {
      const top = Math.round((index / repo.commits.length) * (box.height - 2));
      return [top, top + 1]; // each mark is 2 px high
    }));
    const check = async (picked, pointed, message) => {
      const expected = [[linesOf(picked), 4], [new Set(), 2], [linesOf(pointed), 4]]
        .map(([lines, width]) => Array.from({ length: box.height }, (_, line) => Array(width).fill(lines.has(line))));
      assert.deepEqual(await painted(), expected, message);
    };
    await check([], [], 'nothing');
    for (const [index, place] of [[often, 'picked'], [other, 'pointed']]) {
      await page.locator('.files').evaluate((files, top) => { files.scrollTop = top; }, Math.max(0, index * 6 - 100));
      if (place === 'picked') await clickFile(page, index);
      else await pointAtFile(page, index);
    }
    const [white, lit] = [often, other].map((index) => versionsOf(paths[index]));
    await check(white, lit, 'one file picked, another one pointed at');
    await pointAtNothing(page);
    await check(white, [], 'one file picked');

    // A mark is not in the way of the scrollbar below it.
    await page.mouse.click(box.x + box.width - 9, box.y + Math.max(...linesOf(white)));
    await page.waitForFunction(() => document.querySelector('.versions').scrollTop > 100);
    await checkMarks(page, 'versions', { picked: white }, 'scrolling does not move them');
    assert.deepEqual(problems, []);
  });

  test('a list that fits needs none', async (t) => {
    const { page } = await openGarden(shared, t);
    const count = () => page.locator('.marks > *').count();
    await versions(page).nth(2).hover();
    assert.deepEqual([(await litRows(page, 'files')).length, await count()], [4, 0]);
    await clickFile(page, 2);
    assert.deepEqual([await litRows(page, 'versions'), await touchedVersions(page), await count()], [[2, 3], [2, 3], 0]);
  });
});
