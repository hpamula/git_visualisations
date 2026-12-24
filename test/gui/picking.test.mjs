// What adds files to the picked ones, what takes them away, the lock that stops both, and the frame of the focus.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eventually, openGarden, pickView, pointAtNothing, selectedShas, setUp, title, together, versions, waitForFiles } from './browser.mjs';

const shared = setUp();
const CTRL = { modifiers: ['Control'] };

const file = (page, index) => page.locator('.file').nth(index);
const type = (page, name) => page.locator('.legend button').getByText(name, { exact: true });
const lock = (page, name) => page.locator('[aria-label=blokada]').getByText(name, { exact: true });
const press = async (page, ...keys) => { for (const key of keys) await page.keyboard.press(key); };
const times = (n, key) => Array(n).fill(key);
const picked = (page) => page.locator('.files').evaluate((list) => (
  [...list.querySelectorAll('.file')].flatMap((row, index) => (row.classList.contains('picked') ? [index] : []))));
// Paths of all picked files, also of those that are not in this version.
const lines = (page) => page.locator('.selection textarea').evaluate((field) => (
  field.value.split('\n').filter(Boolean).map((line) => line.split('  ')[0]).toSorted()));
const count = (page) => page.locator('.selection .facts > span').first().innerText();
// The role of the palette that a text is written in.
const roleOf = (locator) => locator.evaluate((element) => {
  const { color } = getComputedStyle(element);
  const probe = document.createElement('i');
  document.body.append(probe);
  const found = ['accent', 'current', 'fg', 'muted'].find((role) => {
    probe.style.color = `var(--${role})`;
    return getComputedStyle(probe).color === color;
  });
  probe.remove();
  return found;
});

// Versions of the garden by what they did, see mock-server.mjs.
async function versionOf(page, mock, subject) {
  const { sha } = mock.repos.get('garden').commits.find((commit) => commit.subject.startsWith(subject));
  return { sha, row: page.locator(`.version[data-sha="${sha}"]`) };
}
const CHANGED = ['grows.txt', 'old.txt', 'rewritten.txt', 'shrinks.txt', 'src/new.mjs']; // by the second version

together('picking files', () => {
  for (const view of ['bars', 'names']) test(`a click adds a file, with Ctrl it takes it away: ${view}`, async (t) => {
    const { page, problems } = await openGarden(shared, t);
    await pickView(page, view);
    for (const index of [2, 5, 2]) await file(page, index).click();
    assert.deepEqual(await picked(page), [2, 5], 'a second click changes nothing');
    if (view === 'names') {
      assert.deepEqual([await roleOf(file(page, 2).locator('.base')), await roleOf(file(page, 3).locator('.base'))], ['current', 'accent']);
    }
    await file(page, 3).click(CTRL);
    assert.deepEqual(await picked(page), [2, 5]);
    await file(page, 2).click(CTRL);
    assert.deepEqual(await picked(page), [5]);
    assert.deepEqual(problems, []);
  });

  test('the same with keys: Enter and space add, with Ctrl they take away', async (t) => {
    const { page } = await openGarden(shared, t);
    await page.locator('.files').focus();
    await file(page, 4).hover();
    await press(page, 'Enter', 'Enter');
    assert.deepEqual(await picked(page), [4]);
    await press(page, 'ArrowDown', ' ');
    assert.deepEqual(await picked(page), [4, 5]);
    await press(page, 'Control+Enter', 'ArrowUp', 'Control+ ');
    assert.deepEqual(await picked(page), []);
  });

  test('Ctrl, Shift and arrows take files away, and put back those that are left again', async (t) => {
    const { page } = await openGarden(shared, t);
    await file(page, 2).click();
    await press(page, ...times(6, 'Shift+ArrowDown'));
    assert.deepEqual(await picked(page), [2, 3, 4, 5, 6, 7, 8]);
    await press(page, ...times(3, 'Control+Shift+ArrowUp'));
    assert.deepEqual(await picked(page), [2, 3, 4], 'from the file that was reached');
    await press(page, 'Control+Shift+ArrowDown');
    assert.deepEqual(await picked(page), [2, 3, 4, 5]);
    await press(page, 'Shift+ArrowDown');
    assert.deepEqual(await picked(page), [2, 3, 4, 5, 6, 7], 'without Ctrl they add again, from the same place');
    await press(page, 'Control+Shift+Home');
    assert.deepEqual(await picked(page), []);
  });

  test('a click on a type adds its files, with Ctrl it takes them away', async (t) => {
    const { page } = await openGarden(shared, t);
    await type(page, '.txt').click();
    const all = await picked(page);
    assert.ok(all.length > 2);
    assert.equal(await roleOf(type(page, '.txt')), 'current', 'another click changes nothing');
    await type(page, '.txt').click();
    assert.deepEqual(await picked(page), all);
    await file(page, all[1]).click(CTRL);
    assert.equal(await roleOf(type(page, '.txt')), 'accent');
    await type(page, '.txt').click(CTRL);
    assert.deepEqual(await picked(page), []);
    await type(page, '.mjs').focus();
    await press(page, 'Enter');
    assert.ok((await picked(page)).length > 0);
    await press(page, 'Control+Enter');
    assert.deepEqual(await picked(page), []);
  });

  test('a click on a version shows it and adds the files that it changed, with Ctrl it only takes them away', async (t) => {
    const { page, mock, problems } = await openGarden(shared, t);
    const second = await versionOf(page, mock, 'Zmień');
    const first = await versionOf(page, mock, 'Start');
    await second.row.click();
    await waitForFiles(page, 'Zmień');
    await eventually(() => lines(page), CHANGED);
    assert.match(await page.locator('.selection textarea').inputValue(), /old\.txt {2}nie ma w tej wersji/);
    await eventually(() => second.row.evaluate((row) => row.classList.contains('idle')), true, 'another click changes nothing');

    await first.row.click(CTRL);
    assert.deepEqual(await selectedShas(page), [second.sha], 'the version stays');
    assert.deepEqual(await lines(page), ['src/new.mjs'], 'the first version added all the others');
    assert.equal(await second.row.evaluate((row) => row.classList.contains('idle')), false);

    await second.row.focus();
    await press(page, 'Enter');
    assert.deepEqual(await lines(page), CHANGED);
    await press(page, 'Control+Enter');
    assert.equal(await count(page), 'zaznaczone: 0');
    assert.deepEqual(problems, []);
  });

  test('comparing versions picks no files', async (t) => {
    const { page, mock } = await openGarden(shared, t);
    const { sha, row } = await versionOf(page, mock, 'Start');
    await row.click({ modifiers: ['Shift'] });
    await waitForFiles(page, '→');
    assert.ok((await selectedShas(page)).includes(sha));
    assert.equal(await count(page), 'zaznaczone: 0');
  });

  test('files of a version are added also when the history comes later', async (t) => {
    const { page, mock } = await shared.open(t, { address: '#repo=garden', prepare: (server) => { server.delay('history', 700); } });
    const { row } = await versionOf(page, mock, 'Zmień');
    await row.click();
    await eventually(() => lines(page), CHANGED);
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
