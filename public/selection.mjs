// The files picked by clicking: one text with a line per file, in the order of the list, easy to copy. Below it, always
// on the screen, how many they are and what can be done with them.
import { button, choice, el } from './dom.mjs';
import { lineOf } from './rows.mjs';
import { strings } from './strings.mjs';

const MAX_LINES = 8; // more of them scroll
const MANY = 2000; // lines, which the browser needs about 50 ms to lay out
const ROOM = '0000'; // how many may be picked before the buttons after the number move
const PAUSE = 150; // ms without a change, before so many lines are written: a key held down brings one after another

// `onLine` gets the path of the file whose line is clicked or reached with an arrow, `onLock` is told that the picked
// files are locked, so that nothing changes them, or no longer. That is not remembered: it belongs to what is picked now.
export function createSelection(onClear, onLine, onLock) {
  let paths = new Set(); // another one after every change
  let files = []; // see show()
  let shown = []; // paths, one per line
  let added = null; // the path picked last, until its line is in sight
  let writing = null; // a timer, while the lines wait to be written
  const count = el('span', { 'data-room': strings.selected(ROOM) });
  const status = el('span', { role: 'status' });
  const text = el('textarea', {
    class: 'mono', readonly: '', wrap: 'off', spellcheck: 'false', 'aria-label': strings.selection,
  });
  const copyButton = button(strings.copy, copy);
  const clearButton = button(strings.clear, dismiss);
  let isLocked = false;
  const lock = choice(strings.lock, Object.entries(strings.locks), (value) => {
    isLocked = value === 'on';
    lock.set(value);
    showClear();
    onLock();
  });
  lock.element.prepend(el('span', {}, `${strings.lock}:`));
  lock.set('off');
  const element = el('div', { class: 'selection', hidden: '' },
    el('div', { class: 'facts' }, count, copyButton, clearButton, lock.element, status),
    text);

  function write() {
    clearTimeout(writing);
    writing = null;
    const present = files.filter((file) => paths.has(file.path));
    const missing = paths.difference(new Set(present.map((file) => file.path)));
    const picked = [...present, ...[...missing].sort().map((path) => ({ path, missing: true }))];
    shown = picked.map((file) => file.path);
    const { scrollTop } = text;
    text.value = picked.map(lineOf).join('\n');
    reached = null;
    const line = shown.indexOf(added);
    added = null;
    const height = text.scrollHeight / picked.length;
    text.scrollTop = line < 0 ? scrollTop : (line + 0.5) * height - text.clientHeight / 2;
  }

  const showClear = () => clearButton.setAttribute('aria-disabled', String(!paths.size || isLocked));

  let reached = null; // index of the line whose file was shown last

  text.addEventListener('click', () => {
    if (text.selectionStart !== text.selectionEnd) return; // a part was marked, to be copied
    reached = text.value.slice(0, text.selectionStart).split('\n').length - 1;
    onLine(shown[reached]);
  });

  // The same with keys: arrows go from line to line, and each shows its file.
  text.addEventListener('keydown', (event) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
    event.preventDefault();
    const lines = text.value.split('\n');
    reached = Math.min(Math.max(reached === null ? 0 : reached + step, 0), lines.length - 1);
    const start = lines.slice(0, reached).reduce((sum, line) => sum + line.length + 1, 0);
    text.setSelectionRange(start, start + lines[reached].length);
    text.scrollTop = (reached + 0.5) * (text.scrollHeight / lines.length) - text.clientHeight / 2;
    onLine(shown[reached]);
  });

  function dismiss() {
    if (!paths.size || isLocked) return;
    paths = new Set();
    onClear();
  }

  async function copy() {
    if (!paths.size) return;
    if (writing) write();
    try {
      await navigator.clipboard.writeText(text.value);
      status.textContent = strings.copied;
    } catch {
      text.focus();
      text.select();
      status.textContent = strings.copyByHand;
    }
  }

  // The field may come up under a double click on a file; the second half of it must not press a button.
  element.addEventListener('click', (event) => { if (event.detail > 1) event.stopPropagation(); }, true);

  return {
    element,
    has: (path) => paths.has(path),
    paths: () => paths,
    isLocked: () => isLocked,
    // `path` is the one that was reached last, null for none.
    replace(next, path) {
      paths = next;
      added = path;
    },
    clear() { paths = new Set(); },
    dismiss,

    // `all` files of what is shown, in the order of the list; picked ones missing there go last.
    show(all) {
      files = all;
      element.hidden = false;
      text.hidden = !paths.size;
      copyButton.setAttribute('aria-disabled', String(!paths.size));
      showClear();
      status.textContent = '';
      count.textContent = strings.selected(paths.size);
      text.rows = Math.min(paths.size, MAX_LINES);
      clearTimeout(writing);
      if (paths.size > MANY) writing = setTimeout(write, PAUSE);
      else write();
    },
  };
}
