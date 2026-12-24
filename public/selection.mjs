// The files picked by clicking: one text with a line per file, in the order of picking, easy to copy.
import { button, el } from './dom.mjs';
import { lineOf } from './rows.mjs';
import { strings } from './strings.mjs';

const MAX_LINES = 8; // more of them scroll

export function createSelection(onClear) {
  const paths = new Set();
  const count = el('span');
  const status = el('span', { role: 'status' });
  const text = el('textarea', {
    class: 'mono', readonly: '', wrap: 'off', spellcheck: 'false', 'aria-label': strings.selection,
  });
  const element = el('div', { class: 'selection', hidden: '' },
    el('div', { class: 'facts' }, count, button(strings.copy, copy), button(strings.clear, dismiss), status),
    text);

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
    toggle(path) { if (!paths.delete(path)) paths.add(path); },
    clear: () => paths.clear(),
    dismiss,

    // `files` are all files of what is shown; a picked one may be missing among them.
    show(files) {
      element.hidden = !paths.size;
      const byPath = new Map(files.filter((file) => paths.has(file.path)).map((file) => [file.path, file]));
      const lines = [...paths].map((path) => lineOf(byPath.get(path) ?? { path, missing: true }));
      const isLonger = lines.length > text.value.split('\n').length;
      status.textContent = '';
      count.textContent = strings.selected(paths.size);
      text.rows = Math.min(lines.length, MAX_LINES);
      text.value = lines.join('\n');
      if (isLonger) text.scrollTop = text.scrollHeight;
    },
  };
}
