// The types of files in the legend of one version: pointing at one lights its files, a click picks them all.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  eventually, openGarden, openGardenComparison, openGroups, pickOption, pickView, pointAtNothing, roleOf, rowPlace, setUp, together, versions, waitForFiles,
} from './browser.mjs';

const shared = setUp();
const TYPES = ['txt', 'mjs', 'css', 'html', 'json']; // as the mock server ranks them

const type = (page, name) => page.locator('.legend button').getByText(name, { exact: true });
const typeOf = (path) => {
  const extension = /[^/]\.([^./]+)$/.exec(path)?.[1].toLowerCase();
  return TYPES.includes(extension) ? `.${extension}` : 'pozostałe';
};
const indexesOf = (files, name) => files.flatMap(({ path }, index) => (typeOf(path) === name ? [index] : []));

// The frame around a type, next to the colour of its sample; null when there is none.
const frameOf = (locator) => locator.evaluate((button) => {
  const { outlineStyle, outlineWidth, outlineColor } = getComputedStyle(button);
  return outlineStyle === 'none' ? null : [`${outlineStyle} ${outlineWidth}`, outlineColor === getComputedStyle(button.querySelector('.part')).backgroundColor];
});

const state = (page) => page.evaluate(() => {
  const isLit = (element) => getComputedStyle(element, '::after').display !== 'none';
  const which = (rows, test) => [...rows].flatMap((row, index) => (test(row) ? [index] : []));
  const files = document.querySelectorAll('.file');
  const rows = document.querySelectorAll('.version');
  return {
    picked: which(files, (row) => row.classList.contains('picked')),
    lit: which(files, isLit),
    versions: which(rows, (row) => isLit(row.querySelector('.check'))),
    white: which(rows, (row) => row.classList.contains('touched')),
    line: document.querySelector('.pointed > div').textContent,
    pressed: [...document.querySelectorAll('.legend [aria-pressed=true]')].map((button) => button.textContent),
  };
});

together('types of files in the legend', () => {
  for (const view of ['bars', 'names']) test(`pointing at one lights its files and their versions, a click picks them: ${view}`, async (t) => {
    const { page, files, problems } = await openGarden(shared, t);
    await pickView(page, view);
    const own = indexesOf(files, '.txt');
    assert.ok(own.length > 2);
    await type(page, '.txt').hover();
    await eventually(async () => (await state(page)).versions.length > 0, true); // the history has come
    const seen = await state(page);
    assert.deepEqual(seen.lit, own);
    assert.deepEqual([seen.picked, seen.white, seen.pressed], [[], [], []]);
    if (view === 'bars') assert.match(seen.line, new RegExp(`^\\.txt  ${own.length} plik`));

    await type(page, '.txt').click();
    const after = await state(page);
    assert.deepEqual([after.picked, after.lit, after.pressed], [own, own, ['.txt']]);
    assert.deepEqual(after.white, seen.versions, 'the versions that were lit are those with white bars now');
    assert.match(await page.locator('.selection').innerText(), new RegExp(`^zaznaczone: ${own.length}\\s`));

    await pointAtNothing(page);
    const left = await state(page);
    assert.deepEqual([left.picked, left.lit, left.versions, left.white], [own, [], [], seen.versions]);
    await type(page, '.txt').click({ modifiers: ['Control'] });
    assert.deepEqual((await state(page)).picked, []);
    assert.deepEqual(problems, []);
  });

  test('with descriptions, names follow what is picked, also in another order', async (t) => {
    const { page, files, problems } = await openGarden(shared, t, { view: 'names' });
    const pinkNames = async () => (await Promise.all((await page.locator('.file .base').all()).map(roleOf)))
      .flatMap((role, index) => (role === 'current' ? [index] : []));
    const own = indexesOf(files, '.mjs');
    await type(page, '.mjs').click();
    assert.deepEqual([(await state(page)).picked, await pinkNames()], [own, own]);
    assert.deepEqual([await frameOf(type(page, '.mjs')), await frameOf(type(page, '.txt'))], [['solid 2px', true], null]);

    // One of them is taken away: the type is not whole any more, and has a click to be completed with.
    await page.locator('.file').nth(own[0]).click({ modifiers: ['Control'] });
    assert.deepEqual([await pinkNames(), await frameOf(type(page, '.mjs')), await roleOf(type(page, '.mjs'))], [own.slice(1), null, 'accent']);
    await pickOption(page, 'największe');
    const { picked } = await state(page);
    assert.equal(picked.length, own.length - 1);
    assert.deepEqual(await pinkNames(), picked);
    await type(page, '.mjs').click();
    assert.equal((await state(page)).picked.length, own.length);
    assert.deepEqual(await pinkNames(), (await state(page)).picked);
    await type(page, '.mjs').click({ modifiers: ['Control'] });
    assert.deepEqual([(await state(page)).picked, await pinkNames(), await frameOf(type(page, '.mjs'))], [[], [], null]);
    assert.deepEqual(problems, []);
  });

  test('types add up, together with single files, and one after another keeps its light', async (t) => {
    const { page, files } = await openGarden(shared, t);
    const [texts, others] = ['.txt', 'pozostałe'].map((name) => indexesOf(files, name));
    const sorted = (list) => [...new Set(list)].toSorted((a, b) => a - b);
    await page.locator('.file').nth(others[0]).click();
    await type(page, '.txt').click();
    assert.deepEqual((await state(page)).picked, sorted([others[0], ...texts]));
    await type(page, 'pozostałe').click();
    const both = await state(page);
    assert.deepEqual(both.picked, sorted([...texts, ...others]), 'the ones that were missing are added');
    assert.deepEqual(both.lit, others);
    assert.deepEqual(both.pressed, ['.txt', 'pozostałe']);

    // Without one of its files a type is not picked as a whole; a click completes it again.
    await page.locator('.file').nth(texts[0]).click({ modifiers: ['Control'] });
    assert.deepEqual((await state(page)).pressed, ['pozostałe']);
    await type(page, '.txt').click();
    assert.deepEqual((await state(page)).pressed, ['.txt', 'pozostałe']);
    await page.keyboard.press('Escape');
    const cleared = await state(page);
    assert.deepEqual([cleared.picked, cleared.pressed], [[], []]);
  });

  test('a type without files in this version does nothing and says so with its colour', async (t) => {
    const { page, mock } = await openGarden(shared, t);
    const repo = mock.repos.get('garden');
    await versions(page).last().click();
    await waitForFiles(page, repo.commits[0].subject);
    await eventually(async () => (await state(page)).picked.length > 0, true); // the files that it changed
    await page.keyboard.press('Escape');
    const { files } = repo.files(repo.commits[0].sha);
    const missing = TYPES.map((name) => `.${name}`).find((name) => !indexesOf(files, name).length);
    assert.ok(missing);
    const colour = (name) => roleOf(type(page, name));
    assert.deepEqual([await colour(missing), await colour('.txt')], ['current', 'accent']);
    await type(page, missing).click({ force: true }); // Playwright waits for a button that says it does nothing
    const { picked, lit } = await state(page);
    assert.deepEqual([picked, lit], [[], []]);
    await type(page, '.txt').click();
    assert.equal(await colour('.txt'), 'current', 'all its files are picked already');
  });

  test('with keys: Tab lights a type, Enter picks it', async (t) => {
    const { page, files } = await openGarden(shared, t);
    await page.locator('.options button').last().focus();
    await page.keyboard.press('Tab');
    assert.deepEqual((await state(page)).lit, indexesOf(files, '.txt'));
    await page.keyboard.press('Enter');
    assert.deepEqual((await state(page)).picked, indexesOf(files, '.txt'));
    await page.keyboard.press('Tab');
    assert.deepEqual((await state(page)).lit, indexesOf(files, '.mjs'));
  });

  test('the pointer goes before the focus: a file or a version that it comes to is the only one that is shown', async (t) => {
    const { page, files } = await openGarden(shared, t);
    await versions(page).nth(2).hover();
    await eventually(async () => (await state(page)).lit.length > 0, true); // the history has come
    const own = (await state(page)).lit;
    await pointAtNothing(page);
    await page.locator('.options button').last().focus();
    await page.keyboard.press('Tab');
    assert.deepEqual((await state(page)).lit, indexesOf(files, '.txt'));

    const index = files.findIndex(({ path }) => path === 'src/index.mjs');
    const { x, y } = await rowPlace(page, index);
    await page.mouse.move(x + 300, y);
    const atFile = await state(page);
    assert.deepEqual([atFile.lit, atFile.versions], [[index], [3]]);
    assert.match(atFile.line, /^src\/index\.mjs /);

    // The focus is still there, so Tab goes on to the next type, and the pointer takes over again.
    await page.keyboard.press('Tab');
    assert.match((await state(page)).line, /^\.mjs /);
    await versions(page).nth(2).hover();
    const atVersion = await state(page);
    assert.deepEqual([atVersion.lit, atVersion.versions], [own, [2]]);
    assert.match(atVersion.line, /^Zmień kilka plików/);
  });

  test('sizes that come later leave the focus and the light where they are', async (t) => {
    const { page, mock, files } = await openGarden(shared, t);
    await page.clock.install();
    await versions(page).nth(1).click(); // another version, whose files will be asked for again after a while
    await versions(page).nth(0).click();
    await waitForFiles(page, 'Hostile');
    await eventually(async () => (await state(page)).picked.length, 6); // those that it changed
    await page.keyboard.press('Escape');
    await type(page, 'pozostałe').focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    const others = indexesOf(files, 'pozostałe');
    const before = await state(page);
    assert.deepEqual(before.lit, others);
    const newest = mock.repos.get('garden').commits.at(-1);
    Object.assign(newest, { changes: { ...newest.changes, 'not-downloaded.bin': 51200 }, unknown: [] });
    await page.clock.fastForward(10_000);
    await page.locator('.file[aria-label="not-downloaded.bin, 50.0 KB"]').waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'pozostałe');
    const after = await state(page);
    assert.deepEqual([after.lit, after.versions], [before.lit, before.versions]);
    const total = others.reduce((sum, index) => sum + (files[index].size ?? 0), 0);
    const line = (bytes) => `pozostałe  ${others.length} pliki  ${(bytes / 1024).toFixed(1)} KB`;
    assert.deepEqual([before.line, after.line], [line(total), line(total + 51200)]);
    await page.keyboard.press('Enter');
    assert.deepEqual((await state(page)).picked, others);
  });

  test('when they could not be read, they come later, without a click', async (t) => {
    const { page, mock, problems } = await openGarden(shared, t, {
      prepare: (server) => { server.failRefresh = true; server.fail('/extensions', 500, 'internal'); },
    });
    const { files } = mock.repos.get('garden').files(mock.repos.get('garden').commits[0].sha);
    await page.clock.install();
    await versions(page).last().click(); // all its sizes are known, so nothing else would be asked for again
    await waitForFiles(page, 'Start');
    await eventually(async () => (await state(page)).picked.length, 9);
    const askAgain = async () => {
      const answer = page.waitForResponse(/\/extensions/);
      await page.clock.fastForward(10_000);
      await (await answer).finished();
    };
    await askAgain();
    assert.equal(await page.locator('.legend button').count(), 0);
    mock.fail('/extensions');
    await askAgain();
    await type(page, '.txt').waitFor();
    assert.equal(await page.locator('.files .part.ext1').count(), indexesOf(files, '.txt').length);
    assert.equal((await state(page)).picked.length, 9);
    const asked = mock.requests.length;
    const refreshed = page.waitForResponse('**/refresh');
    await page.getByText('odśwież', { exact: true }).click();
    await refreshed;
    await page.waitForTimeout(200);
    assert.deepEqual(mock.requests.slice(asked).filter((request) => request.includes('/extensions')), [], 'only until they are there');
    assert.deepEqual(problems, []);
  });

  test('the cursor and the line under a type tell the same as its colour, and so does the cursor at a version', async (t) => {
    const { page } = await openGarden(shared, t);
    const look = async (locator) => {
      await locator.hover();
      return locator.evaluate((element) => [getComputedStyle(element).cursor, getComputedStyle(element).textDecorationLine]);
    };
    const [works, idle] = [['pointer', 'underline'], ['default', 'none']];
    const cursors = () => versions(page).evaluateAll((rows) => rows.map((row) => getComputedStyle(row).cursor));
    const check = async (expected, expectedCursors) => {
      for (const [name, wanted] of Object.entries(expected)) {
        assert.deepEqual(await look(type(page, name)), wanted, name);
        assert.equal(await roleOf(type(page, name)), wanted === works ? 'accent' : 'current', name);
      }
      assert.deepEqual(await cursors(), expectedCursors);
    };
    await type(page, '.mjs').click();
    await eventually(async () => (await state(page)).white, [2, 3]);
    await check({ '.txt': works, '.mjs': idle, '.css': idle }, Array(4).fill('pointer'));
    await page.keyboard.down('Control');
    await check({ '.txt': idle, '.mjs': works, '.css': idle }, ['default', 'default', 'pointer', 'pointer']);
    await page.keyboard.up('Control');
    await versions(page).first().click();
    await eventually(async () => (await cursors())[0], 'default');
    await page.locator('[aria-label=blokada]').getByText('tak', { exact: true }).click();
    await check({ '.txt': idle, '.mjs': idle }, ['default', 'pointer', 'pointer', 'pointer']);
  });

  test('another version keeps picked files, and a comparison names its sides instead', async (t) => {
    const { page } = await openGarden(shared, t);
    await type(page, '.txt').click();
    await versions(page).nth(1).click();
    await waitForFiles(page, '');
    await pointAtNothing(page);
    const { picked, lit } = await state(page);
    assert.ok(picked.length > 0);
    assert.deepEqual(lit, []);
    for (const open of [openGardenComparison, openGroups]) {
      const { page: compared } = await open(shared, t);
      assert.equal(await compared.locator('.legend button').count(), 0);
      assert.equal(await compared.locator('.legend > span').count(), 3);
    }
  });
});
