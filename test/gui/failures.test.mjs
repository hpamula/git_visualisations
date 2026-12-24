// What stays on the screen and what a click can still do when an answer does not come: whatever is pink changes nothing, what
// would try again is blue. And what does not stay when the pointer, the focus or the files that it belongs to are gone.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeRepo } from '../support/mock-server.mjs';
import {
  eventually, nextFrame, openGarden, pointAtNothing, roleOf, rowPlace, selectedShas, setUp, title, together, versions, waitForFiles,
} from './browser.mjs';

const shared = setUp();
const CTRL = { modifiers: ['Control'] };
const GONE = 'wybranej wersji już nie ma';
const BROKEN = 'błąd serwera';

const file = (page, index) => page.locator('.file').nth(index);
const subject = (page, index) => page.locator('.version .subject').nth(index);
const type = (page, name) => page.locator('.legend button').getByText(name, { exact: true });
const repoButton = (page, name) => page.locator('.repos').getByText(name, { exact: true });
const refreshButton = (page) => page.getByText('odśwież', { exact: true });
const lock = (page, name) => page.locator('[aria-label=blokada]').getByText(name, { exact: true });
const count = (page) => page.locator('.selection .facts > span').first().innerText();
const lines = (page) => page.locator('.selection textarea').evaluate((field) => field.value.split('\n').filter(Boolean));
const status = (page) => page.locator('header .status').textContent();
const press = async (page, ...keys) => { for (const key of keys) await page.keyboard.press(key); };
// Indexes of the files and versions that are pointed at, null for none.
const pointed = (page) => page.evaluate(() => ['#pointed', '.aimed'].map((name) => {
  const row = document.querySelector(name);
  return row && [...row.closest('.files, .versions').querySelectorAll('.file, .version')].indexOf(row);
}));

// Of something that can be clicked: blue when a click does something, pink when it changes nothing. The name of a version tells
// the same as its bar, also when it is not on the screen.
const colour = async (locator) => ({ accent: 'blue', current: 'pink' }[await roleOf(locator)]);

together('pink never tries again', () => {
  test('a version whose files could not be read is blue until they come', async (t) => {
    const { mock, page, problems } = await openGarden(shared, t);
    await lock(page, 'tak').click(); // nothing can be picked, so only the files count
    assert.equal(await colour(subject(page, 0)), 'pink');
    mock.fail('/files/', 500, 'internal');
    await versions(page).nth(1).click();
    await title(page).getByText(BROKEN).waitFor();
    assert.deepEqual([await colour(subject(page, 0)), await colour(subject(page, 1))], ['blue', 'blue']);
    assert.equal(await colour(repoButton(page, 'garden')), 'pink', 'a click on it does not ask again');
    const before = mock.requests.length;
    await repoButton(page, 'garden').click();
    await nextFrame(page);
    assert.deepEqual([mock.requests.slice(before), await status(page)], [[], BROKEN]);

    mock.fail('/files/');
    await versions(page).nth(1).click();
    await waitForFiles(page, 'Try something');
    assert.deepEqual([await colour(subject(page, 0)), await colour(subject(page, 1))], ['blue', 'pink']);
    assert.deepEqual(problems, []);
  });

  test('the version that is shown is blue while a remark says that the chosen one is gone', async (t) => {
    const { page, problems } = await openGarden(shared, t);
    await lock(page, 'tak').click();
    await page.evaluate(() => { location.hash = `#repo=garden&v=${'0'.repeat(40)}`; });
    await title(page).getByText(GONE).waitFor();
    assert.equal(await colour(subject(page, 0)), 'blue');
    await versions(page).first().click();
    await title(page).getByText(GONE).waitFor({ state: 'hidden' });
    assert.equal(await colour(subject(page, 0)), 'pink');
    assert.deepEqual(problems, []);
  });

  test('a repository that could not be read is blue, and a click asks again', async (t) => {
    const { mock, page, problems } = await openGarden(shared, t);
    assert.deepEqual([await colour(repoButton(page, 'garden')), await colour(repoButton(page, 'meadow'))], ['pink', 'blue']);
    mock.fail('meadow/versions', 500, 'internal');
    await repoButton(page, 'meadow').click();
    await title(page).getByText(BROKEN).waitFor();
    assert.deepEqual([await colour(repoButton(page, 'garden')), await colour(repoButton(page, 'meadow'))], ['blue', 'blue']);

    mock.fail('meadow/versions');
    await repoButton(page, 'meadow').click();
    await title(page).getByText('to repo nie ma jeszcze żadnej wersji').waitFor();
    assert.equal(await colour(repoButton(page, 'meadow')), 'pink');
    await page.getByText('nie udało się odświeżyć').waitFor();
    const before = mock.requests.length;
    await repoButton(page, 'meadow').click();
    await page.waitForTimeout(200);
    assert.deepEqual(mock.requests.slice(before), []);

    mock.failRefresh = false;
    mock.repos.get('meadow').commitUpstream('Mow', { 'grass.txt': 5 });
    await refreshButton(page).click();
    await waitForFiles(page, 'Mow');
    assert.equal(await colour(repoButton(page, 'meadow')), 'pink');
    assert.deepEqual(problems, []);
  });

  test('a click on a pink version asks for nothing, also when some sizes or the history are missing', async (t) => {
    const { mock, page, problems } = await openGarden(shared, t, {
      prepare: (server) => { server.failRefresh = true; server.fail('/history', 500, 'internal'); },
    });
    await lock(page, 'tak').click();
    assert.equal(await colour(subject(page, 0)), 'pink');
    const before = mock.requests.length;
    await versions(page).first().click();
    await page.waitForTimeout(200);
    assert.deepEqual(mock.requests.slice(before), []);

    // Without the lock, a click asks for the history and picks what it tells. Until then there is nothing to take away.
    await lock(page, 'nie').click();
    mock.fail('/history');
    await file(page, 0).click();
    await page.keyboard.down('Control');
    assert.equal(await colour(subject(page, 0)), 'pink');
    await versions(page).first().click(CTRL);
    await page.waitForTimeout(200);
    assert.deepEqual(mock.requests.slice(before), []);
    await page.keyboard.up('Control');
    assert.equal(await colour(subject(page, 0)), 'blue');
    await versions(page).first().click();
    await eventually(() => count(page), 'zaznaczone: 6');
    assert.equal(await colour(subject(page, 0)), 'pink');
    assert.deepEqual(problems, []);
  });
});

together('missing sizes', () => {
  test('when they cannot be asked for again, files stay, and later ones still come', async (t) => {
    const { mock, page, problems } = await openGarden(shared, t);
    const unknown = page.locator('.file[aria-label^="not-downloaded.bin, brak treści"]');
    const rows = await page.locator('.file').count();
    await file(page, 3).click();
    await page.clock.install();
    const askWith = async (act) => { // and wait for the answer
      const response = page.waitForResponse('**/files/*');
      await act();
      await (await response).finished();
      await nextFrame(page);
    };

    mock.fail('/files/', 500, 'internal');
    await askWith(() => refreshButton(page).click());
    assert.equal(await status(page), '');
    assert.equal(await page.locator('.file').count(), rows);
    assert.equal(await count(page), 'zaznaczone: 1');
    assert.deepEqual(await selectedShas(page), [mock.repos.get('garden').head]);

    mock.fail('/files/');
    mock.repos.get('garden').commits.at(-1).unknown.length = 0;
    await askWith(() => page.clock.fastForward(10_000)); // without a click
    await unknown.waitFor({ state: 'detached' });
    assert.equal(await page.locator('.file').count(), rows);
    assert.deepEqual(problems, []);
  });
});

together('what goes away', () => {
  test('the lit file, when Tab leaves the list or the field at the end of the page', async (t) => {
    const { page } = await openGarden(shared, t);
    for (const index of [2, 5]) await file(page, index).click();
    await pointAtNothing(page);
    await page.locator('.selection textarea').focus();
    await press(page, 'ArrowDown', 'ArrowDown');
    assert.deepEqual(await pointed(page), [5, null]);
    await press(page, 'Tab');
    assert.equal(await page.evaluate(() => document.activeElement === document.body), true, 'the field was the last');
    assert.deepEqual(await pointed(page), [null, null]);

    // Also when nothing follows the list itself.
    await page.locator('.files').focus();
    await press(page, 'ArrowDown');
    const [place] = await pointed(page);
    assert.notEqual(place, null);
    await page.locator('.selection').evaluate((element) => element.style.setProperty('visibility', 'hidden'));
    await press(page, 'Tab');
    assert.equal(await page.evaluate(() => document.activeElement === document.body), true);
    assert.deepEqual(await pointed(page), [null, null]);
  });

  test('not when the whole window loses the focus', async (t) => {
    const { page } = await openGarden(shared, t);
    // The browser tells the element that has the focus, which stays the active one.
    const leaveWindow = () => page.evaluate(() => {
      for (const name of ['blur', 'focusout']) document.activeElement.dispatchEvent(new FocusEvent(name, { bubbles: name === 'focusout' }));
    });
    await page.locator('.files').focus();
    await press(page, 'ArrowDown');
    const place = await pointed(page);
    assert.notEqual(place[0], null);
    await leaveWindow();
    assert.deepEqual(await pointed(page), place);
    await versions(page).nth(1).focus();
    await press(page, 'ArrowDown');
    assert.deepEqual(await pointed(page), [null, 2]);
    await leaveWindow();
    assert.deepEqual(await pointed(page), [null, 2]);
  });

  test('a type that is pointed at, when an error comes in place of the files', async (t) => {
    const { mock, page, problems } = await openGarden(shared, t);
    const lit = () => page.locator('.related').count();
    const pointing = Promise.withResolvers();
    await page.route('**/files/*', async (route) => {
      await pointing.promise;
      await route.continue();
    });
    mock.fail('/files/', 500, 'internal');
    await versions(page).nth(1).click();
    await type(page, '.txt').hover();
    assert.ok(await lit() > 0);
    pointing.resolve();
    await title(page).getByText(BROKEN).waitFor();
    assert.equal(await lit(), 0);
    assert.equal(await page.locator('.pointed > :first-child').textContent(), '');
    assert.deepEqual(problems, []);
  });
});

// A repository with enough files to scroll, and to pick thousands of them.
const openPrairie = async (t, files) => {
  const opened = await shared.open(t, {
    address: '#repo=prairie',
    prepare: (server) => {
      const repo = new FakeRepo('prairie');
      server.failRefresh = true;
      server.repos.set('prairie', repo);
      repo.commit('Sow', Object.fromEntries(Array.from({ length: files }, (_, index) => [`grass-${String(index).padStart(4, '0')}.txt`, 100 + index])));
    },
  });
  await waitForFiles(opened.page, 'Sow');
  return opened;
};

together('many files', () => {
  test('arrows in the field show its files, also when the pointer rests on the list', async (t) => {
    const { page } = await openPrairie(t, 600);
    for (const index of [10, 300, 500]) {
      await page.locator('.files').evaluate((list, top) => { list.scrollTop = top; }, index * 6 - 100);
      await nextFrame(page);
      await file(page, index).click();
    }
    const { x, y } = await rowPlace(page, 490);
    await page.mouse.move(x + 300, y);
    await page.locator('.selection textarea').focus();
    for (const index of [10, 300, 500]) {
      await press(page, 'ArrowDown');
      await nextFrame(page); // the browser tells that rows moved under the pointer
      await nextFrame(page);
      assert.deepEqual(await pointed(page), [index, null]);
    }
  });

  test('thousands of lines are written once no more files come, or when they are copied', async (t) => {
    const { page, problems } = await openPrairie(t, 2500);
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    const written = await page.evaluate(() => {
      const number = () => document.querySelector('.selection textarea').value.split('\n').filter(Boolean).length;
      const press = (text) => [...document.querySelectorAll('button')].find(({ textContent }) => textContent === text).click();
      press('.txt');
      const before = number();
      press('kopiuj');
      return [before, number()];
    });
    assert.deepEqual(written, [0, 2500]);
    assert.equal(await count(page), 'zaznaczone: 2500');
    await eventually(() => page.evaluate(() => navigator.clipboard.readText()).then((text) => text.split('\n').length), 2500);

    const all = await lines(page);
    await file(page, 3).click(CTRL);
    assert.equal(await count(page), 'zaznaczone: 2499');
    await eventually(() => lines(page), all.toSpliced(3, 1));
    await press(page, 'Escape');
    assert.deepEqual([await count(page), await lines(page)], ['zaznaczone: 0', []]);
    assert.deepEqual(problems, []);
  });
});
