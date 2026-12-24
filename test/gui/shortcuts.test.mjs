// The Escape key, and the panel that lists all shortcuts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  eventually, openGarden, openGardenComparison, pickedLines, pickOption, pickView, readPixels, repaint, rowPlace, selectedShas, setUp, title, together,
  versions, waitForFiles, WIDTHS,
} from './browser.mjs';

const shared = setUp();

const field = (page) => page.locator('.selection textarea');
const isPicked = async (page) => [await field(page).isVisible(), await page.locator('.file.picked').count()];
const button = (page, name) => page.locator('.settings').getByText(name, { exact: true });

async function pick(page, ...indexes) {
  for (const index of indexes) {
    const { x, y } = await rowPlace(page, index);
    await page.mouse.click(x + 300, y);
  }
}

together('Escape', () => {
  test('puts all files back, wherever the keyboard is', async (t) => {
    const { page, files, problems } = await openGarden(shared, t);
    const height = () => page.locator('.files').evaluate((list) => list.clientHeight);
    const whole = await height();
    await page.getByText('kolory', { exact: true }).click();
    const places = {
      'nowhere in particular': () => page.evaluate(() => document.activeElement.blur()),
      'the list of files': () => page.locator('.files').focus(),
      'the list of versions': () => versions(page).first().focus(),
      'the field with names': () => field(page).focus(),
      'the button that does the same': () => page.locator('.selection').getByText('wyczyść').focus(),
      'a switch': () => page.locator('.options').getByText('log₂').focus(),
      'the field of a colour': () => page.locator('.color input').first().focus(),
    };
    for (const [name, focus] of Object.entries(places)) {
      await pick(page, 1, 3, 4);
      assert.deepEqual(await isPicked(page), [true, 3], name);
      assert.ok(await height() < whole);
      await focus();
      await page.keyboard.press('Escape');
      assert.deepEqual(await isPicked(page), [false, 0], name);
      assert.equal(await height(), whole, 'the list has its room back');
      const isInField = name.startsWith('the field with') || name.startsWith('the button');
      if (isInField) assert.ok(await page.locator('.files').evaluate((list) => list === document.activeElement), 'the keyboard goes back to the list');
    }
    await pick(page, 2);
    assert.equal(await field(page).inputValue(), `${files[2].path}  4.0 KB`, 'nothing is left of the old ones');
    assert.deepEqual(problems, []);
  });

  test('also in the view with names and in a comparison, for files that are not on the screen', async (t) => {
    const { page, files, problems } = await openGardenComparison(shared, t);
    await pick(page, files.findIndex(({ path }) => path === 'README.md'), files.findIndex(({ path }) => path === 'grows.txt'));
    await pickOption(page, 'różnice');
    await pickView(page, 'names');
    assert.deepEqual(await isPicked(page), [true, 1]);
    await page.keyboard.press('Escape');
    assert.deepEqual(await isPicked(page), [false, 0]);
    await pickOption(page, 'wszystkie');
    await pickView(page, 'bars');
    assert.deepEqual(await isPicked(page), [false, 0]);
    assert.deepEqual(problems, []);
  });

  // A key pressed after a click makes the browser show where the focus is; the lists have the second square for that.
  for (const view of ['bars', 'names']) test(`neither this key nor another one draws a frame around a list: ${view}`, async (t) => {
    const { page, problems } = await openGarden(shared, t, { view });
    await page.locator('.version .part').first().waitFor({ state: 'attached' });
    const picture = async () => {
      await repaint(page);
      return Buffer.from((await readPixels(page)).pixels.buffer);
    };
    const check = async (name, before, ...keys) => {
      for (const key of keys) await page.keyboard.press(key);
      const focus = await page.evaluate(() => {
        const element = document.activeElement;
        return [element.classList[0], element.matches(':focus-visible'), getComputedStyle(element).outlineStyle];
      });
      assert.deepEqual(focus, [name, true, 'none'], `${keys}`);
      assert.ok(before.equals(await picture()), `${name}: the window looks the same after ${keys}`);
    };
    const { x, y } = await rowPlace(page, 4);
    await page.mouse.move(x + 300, y);
    const pointed = await picture();
    await page.mouse.click(x + 300, y);
    assert.deepEqual(await isPicked(page), [true, 1]);
    await check('files', pointed, 'Escape');
    await check('files', pointed, 'b', 'b');
    await check('files', pointed, '+', '0');

    const place = { position: { x: 200, y: 3 } };
    await versions(page).nth(0).hover(place);
    const aimed = await picture();
    await versions(page).nth(0).click(place); // it is the one on the screen, so this only picks the files that it changed
    assert.deepEqual(await isPicked(page), [true, 6]);
    await check('version', aimed, 'Escape');
    await check('version', aimed, '+', '0');
    assert.deepEqual(problems, []);
  });

  test('without picked files it changes nothing, and with them only that', async (t) => {
    const { page, problems } = await openGarden(shared, t);
    await versions(page).nth(1).click();
    await waitForFiles(page, 'Try');
    await versions(page).nth(3).locator('.check').click();
    await waitForFiles(page, '→');
    await button(page, 'skróty').click();
    await page.locator('.files').focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    const look = async () => ({
      address: await page.evaluate(() => location.href),
      versions: await selectedShas(page),
      pointed: await page.locator('.pointed > :first-child').textContent(),
      shortcuts: await page.locator('.shortcuts').isVisible(),
      focus: await page.evaluate(() => document.activeElement.className),
      rows: await page.locator('.file').count(),
    });
    const before = await look();
    assert.ok(before.pointed && before.shortcuts && before.versions.length === 2);
    await page.keyboard.press('Escape');
    assert.deepEqual(await look(), before);
    await page.keyboard.press('Enter');
    assert.deepEqual(await isPicked(page), [true, 1]);
    await page.keyboard.press('Escape');
    assert.deepEqual(await isPicked(page), [false, 0]);
    assert.deepEqual(await look(), before);
    await page.keyboard.press('ArrowDown');
    assert.notEqual((await look()).pointed, before.pointed, 'the keyboard goes on from the same file');
    assert.deepEqual(problems, []);
  });

  test('it does nothing when the field with names is not on the screen', async (t) => {
    const { mock, page, problems } = await openGarden(shared, t);
    const { x, y } = await rowPlace(page, 1);
    await page.mouse.click(x + 300, y);
    mock.fail('/files/', 500, 'internal');
    await versions(page).nth(2).click();
    await title(page).getByText('błąd serwera').waitFor();
    await page.keyboard.press('Escape');
    mock.fail('/files/');
    mock.logOut();
    await versions(page).nth(1).click();
    await page.locator('main input').fill('something');
    await page.keyboard.press('Escape');
    await page.locator('main input').fill(mock.password);
    await page.locator('main input').press('Enter');
    await waitForFiles(page, /./);
    assert.ok((await pickedLines(page)).includes('empty.txt  0 B'), 'the file is still picked');
    assert.deepEqual(problems, []);
  });
});

together('shortcuts', () => {
  test('the panel opens and closes with its button and pushes the list, as the one with colours', async (t) => {
    const { page, problems } = await openGarden(shared, t);
    const panel = page.locator('.shortcuts');
    const place = () => page.locator('.versions').evaluate((list) => list.getBoundingClientRect().top);
    const top = await place();
    assert.equal(await panel.isVisible(), false);
    assert.equal(await button(page, 'skróty').getAttribute('aria-expanded'), 'false');
    assert.equal(await button(page, 'skróty').getAttribute('aria-controls'), await panel.getAttribute('id'));
    await button(page, 'skróty').click();
    assert.equal(await panel.isVisible(), true);
    assert.equal(await button(page, 'skróty').getAttribute('aria-expanded'), 'true');
    assert.equal(await button(page, 'skróty').evaluate((element) => getComputedStyle(element).color), 'rgb(77, 163, 255)');
    const [list, box, settings] = await page.evaluate(() => ['.versions', '.shortcuts', '.settings']
      .map((name) => document.querySelector(name).getBoundingClientRect().toJSON()));
    assert.ok(list.bottom <= box.top && box.bottom <= settings.top, 'nothing is covered');
    assert.equal(list.top, top);
    assert.equal(await panel.evaluate((element) => getComputedStyle(element).position), 'static');
    await button(page, 'skróty').press('Enter');
    assert.equal(await panel.isVisible(), false);
    assert.equal(await button(page, 'skróty').getAttribute('aria-expanded'), 'false');
    assert.equal(await place(), top);
    assert.deepEqual(problems, []);
  });

  test('shortcuts and colours are never open together', async (t) => {
    const { page, problems } = await openGarden(shared, t);
    const open = async () => [await page.locator('.shortcuts').isVisible(), await page.locator('.colors').isVisible(),
      await button(page, 'skróty').getAttribute('aria-expanded'), await button(page, 'kolory').getAttribute('aria-expanded')];
    for (const [name, expected] of [
      ['skróty', [true, false, 'true', 'false']], ['kolory', [false, true, 'false', 'true']], ['skróty', [true, false, 'true', 'false']],
      ['skróty', [false, false, 'false', 'false']], ['kolory', [false, true, 'false', 'true']], ['kolory', [false, false, 'false', 'false']],
    ]) {
      await button(page, name).click();
      assert.deepEqual(await open(), expected, name);
    }
    assert.deepEqual(problems, []);
  });

  for (const width of WIDTHS) test(`every shortcut is on the list, next to what it does: ${width} px`, async (t) => {
    const { page } = await openGarden(shared, t, { width });
    await button(page, 'skróty').click();
    const groups = await page.locator('.shortcuts').evaluate((panel) => Object.fromEntries([...panel.querySelectorAll('h2')].map((name) => (
      [name.textContent, [...name.nextElementSibling.querySelectorAll('dt')].map((key) => [key.textContent, key.nextElementSibling.textContent])]))));
    assert.deepEqual(Object.fromEntries(Object.entries(groups).map(([name, keys]) => [name, keys.map(([key]) => key)])), {
      pliki: ['↑ ↓', 'PgUp PgDn', 'Home End', 'Enter, spacja', 'Shift + ↑ ↓', 'z Ctrl', 'klik, Ctrl + klik'],
      wersje: ['↑ ↓', 'Home End', 'Shift + ↑ ↓', 'Enter', 'Ctrl + Enter', 'spacja', 'Shift + klik'],
      wszędzie: ['Esc', 'B', '+ −', '0', 'Tab'],
    });
    const lines = await page.locator('.shortcuts :is(dt, dd)').evaluateAll((all) => all.map((element) => {
      const { left, right, top } = element.getBoundingClientRect();
      return { text: element.textContent, left, right, top, cut: element.scrollWidth > element.clientWidth };
    }));
    lines.forEach(({ text, cut, right }) => assert.ok(text && !cut && right <= 320, text));
    for (let i = 0; i < lines.length; i += 2) {
      assert.ok(lines[i].top === lines[i + 1].top && lines[i].right <= lines[i + 1].left, `${lines[i].text}: side by side`);
    }
  });

  test('what the list says about versions is true', async (t) => {
    const { mock, page } = await openGarden(shared, t);
    await button(page, 'skróty').click();
    const actions = await page.locator('.shortcuts h2:text-is("wersje") + dl dd').allInnerTexts();
    assert.deepEqual(actions, ['nowsza, starsza wersja', 'najnowsza, najstarsza wersja', 'porównaj pierwszą z ostatnią',
      'pokaż wersję i zaznacz pliki, które zmieniła', 'odznacz te pliki', 'dodaj do porównania albo usuń, a przy porównaniu grup pokaż wersję', 'to samo myszą']);
    const shas = mock.repos.get('garden').versions().versions.map(({ sha }) => sha); // from the newest
    const after = async (key) => {
      await page.keyboard.press(key);
      return shas.indexOf(await page.evaluate(() => document.activeElement.dataset.sha));
    };
    await versions(page).nth(1).focus();
    assert.deepEqual([await after('ArrowUp'), await after('ArrowDown'), await after('End'), await after('Home')], [0, 1, 3, 0]);
    const chosen = async (...indexes) => assert.deepEqual(await selectedShas(page), indexes.map((index) => shas[index]));
    await after('Shift+ArrowDown');
    await after('Shift+ArrowDown');
    await chosen(0, 2);
    await after('Enter');
    await chosen(2);
    await waitForFiles(page, 'Zmień');
    const lines = (await pickedLines(page)).map((line) => line.split('  ')[0]);
    assert.deepEqual(lines, ['grows.txt', 'rewritten.txt', 'shrinks.txt', 'src/new.mjs', 'old.txt']);
    await after('Control+Enter');
    await chosen(2);
    assert.equal(await pickedLines(page), null);
    await after('ArrowDown');
    for (const expected of [[2, 3], [2]]) {
      await after('Space');
      await chosen(...expected);
    }
    for (const expected of [[0, 2], [2]]) {
      await versions(page).nth(0).click({ modifiers: ['Shift'], position: { x: 200, y: 3 } });
      await chosen(...expected);
    }
    assert.equal(await pickedLines(page), null, 'comparing picks nothing');
  });

  test('what the list says about files is true', async (t) => {
    const { page, files } = await openGarden(shared, t);
    await button(page, 'skróty').click();
    const actions = await page.locator('.shortcuts h2:text-is("pliki") + dl dd').allInnerTexts();
    assert.deepEqual(actions, ['poprzedni, następny plik', 'o ekran w górę, w dół', 'pierwszy, ostatni plik', 'zaznacz plik', 'zaznacz kolejne pliki',
      'to samo, ale odznacz', 'zaznacz, odznacz plik, cały typ albo pliki zmienione w wersji']);
    const rows = () => page.locator('.file').evaluateAll((all) => ({
      at: all.findIndex((row) => row.id === 'pointed'), picked: all.flatMap((row, index) => (row.classList.contains('picked') ? [index] : [])),
    }));
    const last = files.length - 1;
    await page.locator('.files').focus();
    for (const [key, at, picked] of [
      ['ArrowDown', 0, []], ['ArrowDown', 1, []], ['ArrowUp', 0, []], ['PageDown', last, []], ['PageUp', 0, []], ['End', last, []], ['Home', 0, []],
      ['Enter', 0, [0]], ['ArrowDown', 1, [0]], ['Space', 1, [0, 1]], ['Shift+ArrowDown', 2, [0, 1, 2]], ['Shift+ArrowDown', 3, [0, 1, 2, 3]],
      ['Control+Enter', 3, [0, 1, 2]], ['Control+Shift+ArrowUp', 2, [0, 1]], ['ArrowUp', 1, [0, 1]], ['Control+Space', 1, [0]],
    ]) {
      await page.keyboard.press(key);
      assert.deepEqual(await rows(), { at, picked }, key);
    }
    await page.keyboard.press('Escape');
    for (const [name, place, expected] of [
      ['a file', page.locator('.file').nth(4), [files[4].path]],
      ['a type', page.locator('.legend button').getByText('.mjs'), ['src/index.mjs', 'src/new.mjs', 'src/a/b/c/deep.mjs']],
      ['a version', versions(page).nth(2), ['grows.txt', 'rewritten.txt', 'shrinks.txt', 'src/new.mjs', 'old.txt']],
    ]) {
      await place.click();
      if (name === 'a version') await waitForFiles(page, 'Zmień');
      assert.deepEqual((await pickedLines(page)).map((line) => line.split('  ')[0]), expected, name);
      await place.click({ modifiers: ['Control'] });
      assert.equal(await pickedLines(page), null, `${name}, with Ctrl`);
    }
  });

  test('in a low window the panel scrolls, the list and the buttons stay in sight', async (t) => {
    const { page } = await openGarden(shared, t);
    await button(page, 'skróty').click();
    await page.setViewportSize({ width: 1440, height: 400 });
    const { list, settings, scrolls } = await page.evaluate(() => ({
      list: document.querySelector('.versions').clientHeight,
      settings: document.querySelector('.settings').getBoundingClientRect().bottom,
      scrolls: document.querySelector('.shortcuts').scrollHeight > document.querySelector('.shortcuts').clientHeight,
    }));
    assert.ok(list >= 80 && settings <= 400 && scrolls, `${list} ${settings} ${scrolls}`);
    // The keyboard gets there, too, and it shows.
    await page.locator('.settings button').first().focus();
    await page.keyboard.press('Shift+Tab');
    const [name, outline] = await page.evaluate(() => [document.activeElement.className, getComputedStyle(document.activeElement).outline]);
    assert.equal(name, 'shortcuts');
    assert.match(outline, /rgb\(77, 163, 255\) solid 2px/);
    await page.keyboard.press('End');
    await page.waitForFunction(() => document.querySelector('.shortcuts').scrollTop > 0);
  });
});

together('keys that work everywhere', () => {
  const panel = (page) => page.locator('#panel');
  const heights = (page) => page.evaluate(() => {
    const boxOf = (name) => document.querySelector(name).getBoundingClientRect().height;
    return { file: boxOf('.file'), bar: boxOf('.file .part'), version: boxOf('.version') };
  });

  test('B hides the panel and brings it back, and files take its room', async (t) => {
    const { page, problems } = await openGarden(shared, t);
    const look = () => page.evaluate(() => {
      const list = document.querySelector('.files');
      const ends = [...list.querySelectorAll('.part')].map((part) => part.getBoundingClientRect().right);
      return { left: document.querySelector('#view').getBoundingClientRect().left, edge: list.getBoundingClientRect().left + list.clientWidth, end: Math.max(...ends) };
    });
    const before = await look();
    assert.equal(before.left, 320);
    for (const key of ['b', 'Shift+B']) {
      await page.keyboard.press(key);
      assert.equal(await panel(page).isVisible(), false, key);
      await page.waitForFunction(() => { // bars get their new lengths with the next frame
        const list = document.querySelector('.files');
        const end = Math.max(...[...list.querySelectorAll('.part')].map((part) => part.getBoundingClientRect().right));
        return Math.abs(end - list.getBoundingClientRect().left - list.clientWidth) < 0.1;
      });
      assert.equal((await look()).left, 0);
      await page.keyboard.press('b');
      assert.equal(await panel(page).isVisible(), true);
      await page.waitForFunction((end) => Math.abs(Math.max(...[...document.querySelectorAll('.files .part')]
        .map((part) => part.getBoundingClientRect().right)) - end) < 0.1, before.end);
      assert.deepEqual(await look(), before);
    }
    // The files work without the panel, and a reload brings it back.
    await page.keyboard.press('b');
    const { x, y } = await rowPlace(page, 4);
    await page.mouse.click(x + 300, y);
    assert.equal(await field(page).inputValue(), 'README.md  1000 B');
    for (let i = 0; i < 2; i += 1) await page.keyboard.down('b'); // the second one is a repeat
    await page.keyboard.up('b');
    assert.equal(await panel(page).isVisible(), true, 'a key held down does it once');
    await page.keyboard.press('b');
    await page.reload();
    await waitForFiles(page, 'Hostile');
    assert.equal(await panel(page).isVisible(), true);
    assert.deepEqual(problems, []);
  });

  test('+ and − change the height of the bars of files and versions, 0 brings it back', async (t) => {
    const { page, problems } = await openGarden(shared, t);
    await page.locator('.version .part').first().waitFor({ state: 'attached' });
    const height = (step) => ({ file: step, bar: step - 1, version: step });
    assert.deepEqual(await heights(page), height(6));
    for (const [key, expected] of [['+', 7], ['=', 8], ['-', 7], ['-', 6], ['-', 5], ['0', 6], ['+', 7]]) {
      await page.keyboard.press(key);
      assert.deepEqual(await heights(page), height(expected), key);
    }
    await page.reload();
    await waitForFiles(page, 'Hostile');
    assert.deepEqual(await heights(page), height(7), 'remembered');
    for (let i = 0; i < 10; i += 1) await page.keyboard.press('-');
    assert.deepEqual(await heights(page), height(2), 'no thinner than a pixel');
    for (let i = 0; i < 40; i += 1) await page.keyboard.press('+');
    assert.deepEqual(await heights(page), height(30));
    await page.keyboard.press('0');
    // Names have their own height.
    await pickView(page, 'names');
    const { file } = await heights(page);
    await page.keyboard.press('+');
    assert.equal((await heights(page)).file, file);
    await pickView(page, 'bars');
    assert.deepEqual(await heights(page), height(6), 'nor does it change unseen');
    assert.deepEqual(problems, []);
  });

  test('all bars of a comparison get higher, with the same gaps', async (t) => {
    const { page, files } = await openGardenComparison(shared, t);
    await pickOption(page, 'często zmieniane');
    const index = await page.locator('.file').evaluateAll((rows) => rows.findIndex((row) => row.ariaLabel.startsWith('~ grows')));
    assert.ok(index >= 0 && files.length);
    for (let i = 0; i < 4; i += 1) await page.keyboard.press('+');
    const same = await page.locator('.file').evaluateAll((rows) => rows.findIndex((row) => row.ariaLabel.startsWith('README.md')));
    const look = (at = index) => page.locator('.file').nth(at).evaluate((row) => {
      const { top, height } = row.getBoundingClientRect();
      return [height, ...[...row.querySelectorAll('.part')].map((part) => part.getBoundingClientRect()).map((part) => [part.top - top, part.height])];
    });
    assert.deepEqual(await look(), [42, [0, 9], [10, 9], [20, 9], [30, 9]]);
    assert.deepEqual(await look(same), [42, [0, 18], [20, 9], [30, 9]], 'one bar for both sizes');
    await page.keyboard.press('0');
    assert.deepEqual(await look(), [26, [0, 5], [6, 5], [12, 5], [18, 5]]);
    assert.deepEqual(await look(same), [26, [0, 10], [12, 5], [18, 5]]);
  });

  test('the bar that is pointed at stays where it is, without one the first in sight does', async (t) => {
    const { page, problems } = await shared.open(t, { prepare: (server) => { server.failRefresh = true; } });
    await waitForFiles(page, /./);
    const list = page.locator('.files');
    await list.evaluate((element) => { element.scrollTop = 6 * 500; });
    const top = (index) => page.locator('.file').nth(index).evaluate((row) => row.getBoundingClientRect().top);
    const pointed = () => page.locator('.file').evaluateAll((rows) => rows.findIndex((row) => row.id === 'pointed'));
    const { x, y } = await rowPlace(page, 550);
    await page.mouse.move(x + 300, y);
    const before = await top(550);
    for (const key of ['+', '+', '+', '-', '0', '-']) {
      await page.keyboard.press(key);
      await page.waitForTimeout(60); // the browser tells what came under the pointer
      assert.equal(await pointed(), 550, key);
      assert.equal(await top(550), before, key);
    }
    await page.keyboard.press('0');
    await page.locator('.settings').hover();
    assert.equal(await pointed(), -1);
    const first = await top(500);
    await page.keyboard.press('+');
    assert.ok(Math.abs(await top(500) - first) < 1);
    assert.deepEqual(problems, []);
  });

  test('where text is typed, and together with Ctrl, Alt or Meta, they do nothing', async (t) => {
    const { mock, page } = await openGarden(shared, t);
    await button(page, 'kolory').click();
    const colour = page.locator('.color input').first();
    await colour.fill('');
    await colour.press('b');
    await colour.press('+');
    await colour.press('0');
    assert.equal(await colour.inputValue(), 'b+0');
    assert.equal(await panel(page).isVisible(), true);
    const before = await heights(page);
    await page.locator('.files').focus();
    for (const modifier of ['Control', 'Alt', 'Meta']) {
      for (const [key, code] of [['b', 'KeyB'], ['+', 'Equal'], ['0', 'Digit0']]) {
        // Sent straight to the page, for the browser has uses of its own for them.
        const isFree = await page.evaluate((init) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })),
          { key, code, ctrlKey: modifier === 'Control', altKey: modifier === 'Alt', metaKey: modifier === 'Meta' });
        assert.ok(isFree, `${modifier} ${key} is left to the browser`);
      }
    }
    assert.deepEqual([await heights(page), await panel(page).isVisible()], [before, true]);

    mock.logOut();
    await versions(page).nth(1).click();
    const password = page.locator('main input');
    await password.press('b');
    await password.press('0');
    assert.equal(await password.inputValue(), 'b0');
  });
});
