// The files picked by clicking: one text with a line per file, in the order of the list, easy to copy.
import { button, el } from './dom.mjs';
import { lineOf } from './rows.mjs';
import { strings } from './strings.mjs';

const MAX_LINES = 8; // more of them scroll

// `onLine` gets the path of the file whose line is clicked.
export function createSelection(onClear, onLine) {
  const paths = new Set();
  let shown = []; // paths, one per line
  let added = null; // the path picked last, until its line is in sight
  const count = el('span');
  const status = el('span', { role: 'status' });
  const text = el('textarea', {
    class: 'mono', readonly: '', wrap: 'off', spellcheck: 'false', 'aria-label': strings.selection,
  });
  const element = el('div', { class: 'selection', hidden: '' },
    el('div', { class: 'facts' }, count, button(strings.copy, copy), button(strings.clear, dismiss), status),
    text);

  text.addEventListener('click', () => {
    if (text.selectionStart !== text.selectionEnd) return; // a part was marked, to be copied
    onLine(shown[text.value.slice(0, text.selectionStart).split('\n').length - 1]);
  });

  function dismiss() {
    if (!paths.size) return;
    paths.clear();
    onClear();
  }

  async function copy() {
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
    paths: () => [...paths],
    toggle(path) {
      added = null;
      if (paths.delete(path)) return;
      paths.add(path);
      added = path;
    },
    // `path` is the one that was reached last.
    replace(list, path) {
      paths.clear();
      for (const each of list) paths.add(each);
      added = path;
    },
    clear: () => paths.clear(),
    dismiss,

    // `files` are all files of what is shown, in the order of the list; picked ones missing there go last.
    show(files) {
      element.hidden = !paths.size;
      const present = files.filter((file) => paths.has(file.path));
      const missing = paths.difference(new Set(present.map((file) => file.path)));
      const picked = [...present, ...[...missing].sort().map((path) => ({ path, missing: true }))];
      shown = picked.map((file) => file.path);
      const { scrollTop } = text;
      status.textContent = '';
      count.textContent = strings.selected(paths.size);
      text.rows = Math.min(picked.length, MAX_LINES);
      text.value = picked.map(lineOf).join('\n');
      const line = shown.indexOf(added);
      added = null;
      const height = text.scrollHeight / picked.length;
      text.scrollTop = line < 0 ? scrollTop : (line + 0.5) * height - text.clientHeight / 2;
    },
  };
}
