// What adds files to the picked ones, what takes them away, the lock that stops both, and the frame of the focus.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  checkSquares, COLOURS, eventually, openGarden, openGroups, pickedLines, pickView, pixel, pointAtNothing, readPixels, roleOf, selectedShas, setUp, title,
  together, touchedVersions, versions, waitForFiles, WIDTHS,
} from './browser.mjs';

const shared = setUp();
const CTRL = { modifiers: ['Control'] };
const KEYS = ['Control', 'Meta']; // the second one is Command, on a Mac

const file = (page, index) => page.locator('.file').nth(index);
const type = (page, name) => page.locator('.legend button').getByText(name, { exact: true });
const lock = (page, name) => page.locator('[aria-label=blokada]').getByText(name, { exact: true });
const press = async (page, ...keys) => { for (const key of keys) await page.keyboard.press(key); };
const times = (n, key) => Array(n).fill(key);
const picked = (page) => page.locator('.files').evaluate((list) => (
  [...list.querySelectorAll('.file')].flatMap((row, index) => (row.classList.contains('picked') ? [index] : []))));
// Paths of all picked files, also of those that are not in this version.
const lines = async (page) => (await pickedLines(page) ?? []).map((line) => line.replace(/^[+−~] /, '').split('  ')[0]).toSorted();
const count = (page) => page.locator('.selection .facts > span').first().innerText();
// Versions of a small repository by what they did, see mock-server.mjs.
async function versionOf(page, mock, subject, repo = 'garden') {
  const { sha } = mock.repos.get(repo).commits.find((commit) => commit.subject.startsWith(subject));
  return { sha, row: page.locator(`.version[data-sha="${sha}"]`) };
}
const CHANGED = ['grows.txt', 'old.txt', 'rewritten.txt', 'shrinks.txt', 'src/new.mjs']; // by the second version

together('picking files', () => {
  for (const view of ['bars', 'names']) for (const key of KEYS) test(`a click adds a file, with ${key} it takes it away: ${view}`, async (t) => {
    const { page, problems } = await openGarden(shared, t);
    await pickView(page, view);
    for (const index of [2, 5, 2]) await file(page, index).click();
    assert.deepEqual(await picked(page), [2, 5], 'a second click changes nothing');
    if (view === 'names') {
      assert.deepEqual([await roleOf(file(page, 2).locator('.base')), await roleOf(file(page, 3).locator('.base'))], ['current', 'accent']);
    }
    await file(page, 3).click({ modifiers: [key] });
    assert.deepEqual(await picked(page), [2, 5]);
    await file(page, 2).click({ modifiers: [key] });
    assert.deepEqual(await picked(page), [5]);
    assert.deepEqual(problems, []);
  });

  for (const key of KEYS) test(`the same with keys: Enter and space add, with ${key} they take away`, async (t) => {
    const { page } = await openGarden(shared, t);
    await page.locator('.files').focus();
    await file(page, 4).hover();
    await press(page, 'Enter', 'Enter');
    assert.deepEqual(await picked(page), [4]);
    await press(page, 'ArrowDown', ' ');
    assert.deepEqual(await picked(page), [4, 5]);
    await press(page, `${key}+Enter`, 'ArrowUp', `${key}+ `);
    assert.deepEqual(await picked(page), []);
  });

  for (const key of KEYS) test(`${key}, Shift and arrows take files away, and put back those that are left again`, async (t) => {
    const { page } = await openGarden(shared, t);
    await file(page, 2).click();
    await press(page, ...times(6, 'Shift+ArrowDown'));
    assert.deepEqual(await picked(page), [2, 3, 4, 5, 6, 7, 8]);
    await press(page, ...times(3, `${key}+Shift+ArrowUp`));
    assert.deepEqual(await picked(page), [2, 3, 4], 'from the file that was reached');
    await press(page, `${key}+Shift+ArrowDown`);
    assert.deepEqual(await picked(page), [2, 3, 4, 5]);
    await press(page, 'Shift+ArrowDown');
    assert.deepEqual(await picked(page), [2, 3, 4, 5, 6, 7], 'without Ctrl they add again, from the same place');
    await press(page, `${key}+Shift+Home`);
    assert.deepEqual(await picked(page), []);
  });

  for (const [view, key] of [['bars', 'Control'], ['names', 'Meta']]) test(`a click on a type adds its files, with ${key} it takes them away: ${view}`, async (t) => {
    const { page } = await openGarden(shared, t, { view });
    await type(page, '.txt').click();
    const all = await picked(page);
    assert.ok(all.length > 2);
    assert.equal(await roleOf(type(page, '.txt')), 'current', 'another click changes nothing');
    await type(page, '.txt').click();
    assert.deepEqual(await picked(page), all);
    await file(page, all[1]).click({ modifiers: [key] });
    assert.equal(await roleOf(type(page, '.txt')), 'accent');
    await type(page, '.txt').click({ modifiers: [key] });
    assert.deepEqual(await picked(page), []);
    await type(page, '.mjs').focus();
    for (const own of ['Enter', ' ']) {
      await press(page, own);
      assert.equal((await picked(page)).length, 3, `${own} adds`);
      await press(page, `${key}+${own}`);
      assert.deepEqual(await picked(page), [], `${key} + ${own} takes away`);
    }
  });

  for (const key of KEYS) test(`a click on a version shows it and adds the files that it changed, with ${key} it only takes them away`, async (t) => {
    const { page, mock, problems } = await openGarden(shared, t);
    const second = await versionOf(page, mock, 'Zmień');
    const first = await versionOf(page, mock, 'Start');
    await second.row.click();
    await waitForFiles(page, 'Zmień');
    await eventually(() => lines(page), CHANGED);
    assert.match(await page.locator('.selection textarea').inputValue(), /old\.txt {2}nie ma w tej wersji/);
    await eventually(() => second.row.evaluate((row) => row.classList.contains('idle')), true, 'another click changes nothing');

    await first.row.click({ modifiers: [key] });
    assert.deepEqual(await selectedShas(page), [second.sha], 'the version stays');
    assert.deepEqual(await lines(page), ['src/new.mjs'], 'the first version added all the others');
    assert.equal(await second.row.evaluate((row) => row.classList.contains('idle')), false);

    await second.row.focus();
    await press(page, 'Enter');
    assert.deepEqual(await lines(page), CHANGED);
    await press(page, `${key}+Enter`);
    assert.equal(await count(page), 'zaznaczone: 0');
    assert.deepEqual(problems, []);
  });

  test('comparing versions picks no files, in whichever way they are chosen', async (t) => {
    const { page, mock } = await openGarden(shared, t);
    const [newest, side, second, first] = await Promise.all(['<b>Hostile', 'Try', 'Zmień', 'Start'].map((subject) => versionOf(page, mock, subject)));
    const chosen = async (...some) => {
      assert.deepEqual(await selectedShas(page), some.map(({ sha }) => sha));
      assert.equal(await count(page), 'zaznaczone: 0');
    };
    await first.row.click({ modifiers: ['Shift'] });
    await waitForFiles(page, '→');
    await chosen(newest, first);
    await second.row.locator('.check').click();
    await chosen(second, first);
    await press(page, ' ');
    await chosen(first);
    await press(page, 'Shift+ArrowUp');
    await chosen(side, second);
    await press(page, 'Shift+ArrowDown');
    await chosen(second);
  });

  test('files of a version are added also when the history comes later', async (t) => {
    const { page, mock } = await shared.open(t, { address: '#repo=garden', prepare: (server) => { server.delay('history', 700); } });
    const { row } = await versionOf(page, mock, 'Zmień');
    await row.click();
    await eventually(() => lines(page), CHANGED);
  });
});

together('picking while groups are compared', () => {
  const openRepo = (page, name) => page.locator('.repo button').getByText(name, { exact: true }).click();

  test('a click on a version changes it in its group and adds its files, with Ctrl it takes them away, with Shift it adds none', async (t) => {
    const { page, mock, problems } = await openGroups(shared, t);
    const second = await versionOf(page, mock, 'Zmień');
    const address = () => page.evaluate(() => location.hash);
    await second.row.click();
    await eventually(() => lines(page), CHANGED);
    await waitForFiles(page, 'porównanie grup repo');
    assert.deepEqual([await selectedShas(page), await address()], [[second.sha], `#repo=garden&v=${second.sha}&g1=garden@${second.sha}&g2=meadow`]);
    assert.deepEqual(await pickedLines(page), ['~ grows.txt  4.0 KB → 60 B', '− rewritten.txt  2.0 KB', '− shrinks.txt  1.0 KB', '− src/new.mjs  5.9 KB',
      'old.txt  nie ma w tej wersji']);
    assert.deepEqual(await touchedVersions(page), [2, 3]);

    // The other member has versions of its own, and a file of the same name is the same line.
    await openRepo(page, 'meadow');
    const [mow, rake] = await Promise.all(['Mow', 'Rake'].map((subject) => versionOf(page, mock, subject, 'meadow')));
    await rake.row.waitFor();
    await eventually(() => touchedVersions(page), [0, 1]);
    assert.deepEqual(await lines(page), CHANGED);
    await mow.row.click(CTRL);
    assert.deepEqual([await selectedShas(page), await lines(page)], [[rake.sha], CHANGED.filter((path) => path !== 'grows.txt')]);
    await rake.row.click();
    assert.deepEqual(await lines(page), [...CHANGED, 'rake.css'].toSorted());
    await mow.row.click({ modifiers: ['Shift'] });
    await waitForFiles(page, 'porównanie grup repo');
    assert.deepEqual([await selectedShas(page), await lines(page)], [[mow.sha], [...CHANGED, 'rake.css'].toSorted()]);
    assert.deepEqual(problems, []);
  });

  test('locked files stay when a version, the groups and the repository change, until the next place after the lock', async (t) => {
    const { page, mock, problems } = await openGroups(shared, t);
    const [second, first] = await Promise.all(['Zmień', 'Start'].map((subject) => versionOf(page, mock, subject)));
    await second.row.click();
    await eventually(() => lines(page), CHANGED);
    await lock(page, 'tak').click();
    const steps = {
      'another version': [() => first.row.click(), 'porównanie grup repo'],
      'files of a version taken away': [() => second.row.click(CTRL), 'porównanie grup repo'],
      'a group without its only member': [() => page.getByRole('button', { name: 'meadow, grupa 2' }).click(), 'Start'],
      'another member': [() => page.getByRole('button', { name: 'landscape, grupa 2' }).click(), 'porównanie grup repo'],
      'another repository': [() => openRepo(page, 'meadow'), 'Rake'],
    };
    for (const [name, [act, shown]] of Object.entries(steps)) {
      await act();
      await waitForFiles(page, shown);
      assert.deepEqual(await lines(page), CHANGED, name);
    }
    assert.deepEqual(await pickedLines(page), ['grows.txt  60 B', ...CHANGED.slice(1).map((path) => `${path}  nie ma w tej wersji`)]);
    await lock(page, 'nie').click();
    assert.deepEqual(await lines(page), CHANGED, 'they belong to this repository now');
    await file(page, 0).click(CTRL);
    assert.equal((await lines(page)).length, 4);
    await openRepo(page, 'garden');
    await waitForFiles(page, 'Hostile');
    assert.equal(await count(page), 'zaznaczone: 0');
    assert.deepEqual(problems, []);
  });
});

together('colours while Ctrl is held', () => {
  // Roles of the colours of all types, versions and names of files.
  const roles = async (page) => {
    const each = async (locator) => Promise.all((await locator.all()).map(roleOf));
    return {
      types: await each(page.locator('.legend button')),
      versions: await each(page.locator('.version .subject')),
      files: await each(page.locator('.file .base')),
    };
  };

  for (const key of ['Control', 'Meta']) test(`they tell what would be taken away: ${key}`, async (t) => {
    const { page, files, problems } = await openGarden(shared, t);
    await pickView(page, 'names');
    const index = files.findIndex(({ path }) => path === 'src/new.mjs');
    await file(page, index).click();
    await pointAtNothing(page);
    const before = await roles(page);
    assert.deepEqual(before.files, files.map((_, i) => (i === index ? 'current' : 'accent')));
    assert.deepEqual(before.types, ['accent', 'accent', 'current', 'accent', 'current', 'accent'], 'there is no .css and no .json');
    assert.ok(before.versions.every((role) => role === 'accent'));

    await page.keyboard.down(key);
    const held = await roles(page);
    assert.deepEqual(held.files, files.map((_, i) => (i === index ? 'accent' : 'current')));
    assert.deepEqual(held.types, ['current', 'accent', 'current', 'current', 'current', 'current'], 'only .mjs has a picked file');
    const touched = await versions(page).evaluateAll((rows) => rows.map((row) => row.classList.contains('touched')));
    assert.ok(touched.includes(true) && touched.includes(false));
    assert.deepEqual(held.versions, touched.map((is) => (is ? 'accent' : 'current')));
    await page.keyboard.up(key);
    assert.deepEqual(await roles(page), before);

    await lock(page, 'tak').click();
    await page.keyboard.down(key);
    const locked = await roles(page);
    assert.ok([...locked.files, ...locked.types, ...locked.versions].every((role) => role === 'current'));
    await page.keyboard.up(key);
    assert.deepEqual(problems, []);
  });

  test('they are as always when the key goes up in another window', async (t) => {
    const { page } = await openGarden(shared, t);
    await page.keyboard.down('Control');
    assert.equal(await roleOf(type(page, '.txt')), 'current');
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    assert.equal(await roleOf(type(page, '.txt')), 'accent');
  });

  test('a type takes away also files that this version does not have', async (t) => {
    const { page, mock } = await openGarden(shared, t);
    const { row } = await versionOf(page, mock, 'Zmień');
    await row.click();
    await eventually(() => lines(page), CHANGED); // old.txt was deleted
    await type(page, '.txt').click(CTRL);
    assert.deepEqual(await lines(page), ['src/new.mjs']);
    await page.keyboard.down('Control');
    assert.deepEqual([await roleOf(type(page, '.txt')), await roleOf(type(page, '.mjs'))], ['current', 'accent']);
  });
});

together('the lock of picked files', () => {
  test('nothing changes them until it is off', async (t) => {
    const { page, mock, problems } = await openGarden(shared, t);
    const { sha, row } = await versionOf(page, mock, 'Zmień');
    await pickView(page, 'names');
    for (const index of [2, 5]) await file(page, index).click();
    const paths = await lines(page);
    await lock(page, 'tak').click();
    assert.equal(await roleOf(file(page, 3).locator('.base')), 'current');
    assert.equal(await roleOf(type(page, '.txt')), 'current');
    assert.equal(await roleOf(page.getByRole('button', { name: 'wyczyść' })), 'current');

    await file(page, 3).click();
    await file(page, 2).click(CTRL);
    await press(page, 'Shift+ArrowDown', 'Control+Shift+ArrowUp', 'Enter', 'Escape');
    await type(page, '.txt').click({ force: true });
    await type(page, '.txt').click({ force: true, ...CTRL });
    await page.getByRole('button', { name: 'wyczyść' }).click({ force: true });
    assert.deepEqual(await picked(page), [2, 5]);

    await row.click();
    await waitForFiles(page, 'Zmień');
    assert.deepEqual(await selectedShas(page), [sha], 'versions are shown as always');
    assert.deepEqual(await lines(page), paths);
    await page.locator('.repo button').getByText('meadow', { exact: true }).click();
    await page.locator('.repo button').getByText('garden', { exact: true }).click();
    await waitForFiles(page, 'Hostile');
    assert.deepEqual(await lines(page), paths, 'also after another repository');

    await lock(page, 'nie').click();
    await file(page, 2).click(CTRL);
    assert.deepEqual(await picked(page), [5]);
    await press(page, 'Escape');
    assert.equal(await count(page), 'zaznaczone: 0');
    assert.deepEqual(problems, []);
  });

  test('it is there before anything is picked, and is off after a reload', async (t) => {
    const { page } = await openGarden(shared, t);
    await lock(page, 'tak').click();
    await file(page, 3).click();
    assert.equal(await count(page), 'zaznaczone: 0');
    await page.reload();
    await waitForFiles(page, 'Hostile');
    await file(page, 3).click();
    assert.equal(await count(page), 'zaznaczone: 1');
  });
});

// What has a frame: the text or the label of an element, or the list whose frame is shown.
const framed = (page) => page.evaluate(() => {
  const focused = document.activeElement;
  const list = [...document.querySelectorAll('.marked')].find((each) => getComputedStyle(each, '::after').content !== 'none');
  if (list) return list.closest('#panel') ? 'versions' : 'files';
  if (getComputedStyle(focused).outlineStyle === 'none') return null;
  return focused.id === 'shortcuts' ? 'skróty (lista)' : focused.ariaLabel || focused.textContent;
});

together('the frame of the focus', () => {
  test('Tab shows it, a pointer hides it, and other keys do not bring it back', async (t) => {
    const { page } = await openGarden(shared, t);
    await file(page, 3).click();
    await press(page, 'Escape');
    assert.equal(await framed(page), null);
    await press(page, 'ArrowDown', 'Enter');
    assert.equal(await framed(page), null);
    await press(page, 'Shift+Tab');
    assert.equal(await framed(page), 'pozostałe');
    await press(page, 'Tab');
    assert.equal(await framed(page), 'files');
    await press(page, 'Escape');
    assert.equal(await framed(page), 'files', 'Escape changes only what is picked');
    await file(page, 3).click();
    assert.equal(await framed(page), null);
    await versions(page).first().focus();
    await press(page, 'Tab', 'Shift+Tab');
    assert.equal(await framed(page), 'versions');
  });

  test('Tab reaches all that can be clicked, and shows where it is', async (t) => {
    const { page } = await openGarden(shared, t);
    await file(page, 3).click();
    await pointAtNothing(page);
    await page.locator('.repo button').first().focus();
    const missing = new Set(await page.evaluate(() => {
      const all = [...document.querySelectorAll('button, input, textarea, .files, .versions')].filter((element) => element.checkVisibility());
      all.forEach((element, index) => { element.dataset.stop = index; });
      return all.map((_, index) => String(index));
    }));
    for (let i = 0; i < 60 && missing.size; i++) {
      await press(page, 'Tab');
      const stop = await page.evaluate(() => document.activeElement.closest('[data-stop]')?.dataset.stop);
      if (stop === undefined) continue; // the browser itself has the focus between the end of the page and its beginning
      assert.notEqual(await framed(page), null);
      missing.delete(stop);
    }
    assert.deepEqual([...missing], []);
  });

  for (const width of WIDTHS) test(`it is whole around every button of the header: ${width} px`, async (t) => {
    const { page } = await openGarden(shared, t, { width });
    await versions(page).last().click(); // with a short subject, types are just below the switches
    await waitForFiles(page, 'Start');
    await eventually(() => count(page), 'zaznaczone: 9');
    await press(page, 'Escape');
    const blue = pixel(COLOURS.dark.accent);
    const buttons = page.locator('header button').filter({ visible: true });
    assert.equal(await buttons.count(), 13); // seven options and six types
    await page.locator('#panel button').filter({ visible: true }).last().focus();
    for (let index = 0; index < 13; index += 1) {
      await press(page, 'Tab');
      const box = await buttons.nth(index).evaluate((button) => {
        if (button !== document.activeElement) return null;
        const { left, top, right, bottom } = button.getBoundingClientRect();
        const [x, y] = [Math.floor(left) - 3, Math.floor(top) - 3];
        return { x, y, width: Math.ceil(right) + 3 - x, height: Math.ceil(bottom) + 3 - y };
      });
      assert.ok(box, `Tab ${index}`);
      const { width: columns, pixels } = await readPixels(page, box);
      // The longest line of blue in any row or column of the first or the last px.
      const longest = (cells) => Math.max(...cells.map((colour) => colour === blue).join('').split('false').map((run) => run.length / 4));
      const row = (y) => [...pixels.subarray(y * columns, (y + 1) * columns)];
      const column = (x) => Array.from({ length: box.height }, (_, y) => pixels[y * columns + x]);
      const side = (lineAt, last) => Math.max(...[0, 1, 2, 3].map((i) => longest(lineAt(Math.abs(last - i)))));
      const sides = [side(row, 0), side(row, box.height - 1), side(column, 0), side(column, columns - 1)];
      const enough = [box.width - 5, box.width - 5, box.height - 5, box.height - 5];
      assert.ok(sides.every((length, i) => length >= enough[i]), `${await buttons.nth(index).innerText()}: ${sides} of ${enough}`);
    }
  });

  test('it leaves the last row of a list free, also the thinnest one', async (t) => {
    const { page } = await shared.open(t, { address: '#repo=landscape', prepare: (server) => { server.failRefresh = true; } });
    await waitForFiles(page, '');
    await page.getByText('nie udało się odświeżyć').waitFor();
    await press(page, ...times(4, '-')); // 2 px from one row to the next
    await page.locator('header button').filter({ visible: true }).last().focus();
    await press(page, 'Tab', 'End');
    assert.equal(await framed(page), 'files');
    const last = await page.locator('.file').count() - 1;
    await checkSquares(page, { files: { rows: [last - 1, last], height: 1, lit: [last] } }, 'the end of the list of files');
    await versions(page).first().focus();
    await press(page, 'Tab', 'Shift+Tab', 'End');
    assert.equal(await framed(page), 'versions');
    const oldest = await versions(page).count() - 1;
    await checkSquares(page, { versions: { rows: [oldest - 1, oldest], height: 1, lit: [oldest], frame: 2 } }, 'the end of the list of versions');
  });

  test('in a low window the list of shortcuts is read with keys', async (t) => {
    const { page } = await openGarden(shared, t);
    await page.setViewportSize({ width: 1440, height: 420 });
    const button = page.getByRole('button', { name: 'skróty' });
    await button.click();
    for (let i = 0; i < 8 && await framed(page) !== 'skróty (lista)'; i++) await press(page, 'Shift+Tab');
    assert.equal(await framed(page), 'skróty (lista)');
    const left = () => page.locator('.shortcuts').evaluate((list) => list.scrollHeight - list.clientHeight - list.scrollTop);
    assert.ok(await left() > 20);
    await press(page, 'End');
    await eventually(async () => await left() < 1, true);
  });

  test('arrows in the field of picked files show one after another', async (t) => {
    const { page } = await openGarden(shared, t);
    for (const index of [2, 5, 8]) await file(page, index).click();
    await page.locator('.selection textarea').focus();
    const pointed = () => page.locator('.file').evaluateAll((rows) => rows.findIndex((row) => row.id === 'pointed'));
    const seen = [];
    for (const key of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp']) {
      await press(page, key);
      seen.push(await pointed());
    }
    assert.deepEqual(seen, [2, 5, 8, 8, 5]);
  });
});

together('the most popular types', () => {
  test('they are those of the repositories that are shown', async (t) => {
    const { page } = await openGarden(shared, t, {
      prepare: (server) => {
        server.failRefresh = true;
        server.rankings.set('garden', ['txt', 'mjs']).set('landscape', ['css', 'json']).set('garden,landscape', ['txt', 'css']);
      },
    });
    const legend = () => page.locator('.legend button').allInnerTexts();
    assert.deepEqual(await legend(), ['.txt', '.mjs', 'pozostałe']);
    const name = await page.locator('.repo button').first().innerText();
    await page.locator('.repo button').first().click();
    await eventually(legend, ['.css', '.json', 'pozostałe'], name);
    await page.getByRole('button', { name: 'kolory' }).click();
    assert.match(await page.locator('.colors').innerText(), /\.css[\s\S]*\.json/);
    await page.locator('.repo button').getByText('garden', { exact: true }).click();
    await eventually(legend, ['.txt', '.mjs', 'pozostałe']);
    assert.match(await title(page).innerText(), /Hostile/);

    // Groups are ranked together.
    await page.getByRole('button', { name: 'garden, grupa 1' }).click();
    await page.getByRole('button', { name: 'landscape, grupa 2' }).click();
    await page.getByRole('button', { name: 'garden, grupa 1' }).waitFor();
    await eventually(() => page.locator('.colors').innerText().then((text) => [/\.txt/, /\.css/, /\.mjs/, /\.json/].map((each) => each.test(text))),
      [true, true, false, false]);
  });
});
