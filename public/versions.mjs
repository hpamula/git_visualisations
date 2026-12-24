// The list of versions: one or two of them selected, moved through with the keyboard.
import { el, visible } from './dom.mjs';
import { scales } from './scale.mjs';
import { formatDate, formatSize, strings } from './strings.mjs';

export const shortSha = (sha) => sha.slice(0, 8);

// The next selection, in the order of picking. `join` adds to or removes from a comparison.
export function pick(selected, sha, join) {
  if (!join) return [sha];
  if (!selected.includes(sha)) return [...selected.slice(-1), sha];
  return selected.length > 1 ? selected.filter((other) => other !== sha) : selected;
}

const contents = new WeakMap(); // row -> what it shows

const detailsOf = (version) => [
  shortSha(version.sha),
  formatDate(new Date(version.time * 1000)),
  ...version.tags.map((tag) => visible(strings.tag(tag))),
  ...(version.branch === null ? [] : [visible(strings.branch(version.branch))]),
];

function versionRow(version) {
  const [sha, ...others] = detailsOf(version);
  const details = [el('span', { class: 'mono' }, sha), ...others.map((text) => el('span', {}, text))];

  const row = el('div', { class: 'version', role: 'option', tabindex: '-1', 'aria-selected': 'false' },
    el('span', { class: 'check' }),
    el('div', { class: 'subject' }, visible(version.subject)),
    el('div', { class: 'details' }, ...details),
    el('div', { class: 'total' }));
  row.dataset.sha = version.sha;
  contents.set(row, JSON.stringify(version));
  return row;
}

// Rows are bars alone or names with bars, as chosen for files. `onPoint` gets { subject, details } of the
// version whose bar is pointed at, null for none.
export function createVersionList(onPick, onPoint) {
  const element = el('div', {
    class: 'versions', 'data-view': 'bars', role: 'listbox', 'aria-multiselectable': 'true', 'aria-label': strings.versions,
  });
  let rows = new Map();
  let current = null; // the one row reachable with Tab

  // ---- The size of the whole repository in each version, as a bar; the largest one fills the width.

  const sizes = new Map(); // sha -> bytes, null when unknown
  let display = {}; // { view, scale, height }, set before the first versions come

  function showBars() {
    const max = Math.max(0, ...[...rows.keys()].map((sha) => sizes.get(sha) ?? 0));
    for (const [sha, row] of rows) {
      const size = sizes.get(sha) ?? null;
      const part = el('span', { class: 'part muted' });
      part.style.setProperty('width', `${scales[display.scale](size ?? 0, max) * 100}%`);
      row.lastElementChild.replaceChildren(...(size === null ? [] : [part]));
      const { subject, details } = nameOf(row);
      row.setAttribute('aria-label', [subject, ...details].join(', '));
    }
  }

  function nameOf(row) {
    const version = JSON.parse(contents.get(row));
    const size = sizes.get(version.sha);
    const sizeText = size === undefined ? [] : [size === null ? strings.unknownSize : formatSize(size)];
    return { subject: visible(version.subject), details: [...detailsOf(version), ...sizeText] };
  }

  // ---- Pointing at a bar. As with files: rows that keys move under a resting pointer do not count.

  let pointed = null; // row
  let byKeys = false;

  function point(row) {
    if (display.view !== 'bars') row = null;
    if (row === pointed) return;
    pointed?.classList.remove('aimed');
    pointed = row;
    pointed?.classList.add('aimed');
    onPoint(row && nameOf(row));
  }

  element.addEventListener('pointerover', (event) => { if (!byKeys) point(event.target.closest('.version')); });
  element.addEventListener('pointermove', (event) => {
    if (byKeys) point(event.target.closest('.version'));
    byKeys = false;
  });
  element.addEventListener('wheel', () => { byKeys = false; }, { passive: true });
  element.addEventListener('pointerleave', (event) => { if (event.pointerType !== 'touch') point(null); });
  element.addEventListener('focusin', (event) => point(event.target.closest('.version')));
  element.addEventListener('focusout', () => point(null));

  function setCurrent(row) {
    current?.setAttribute('tabindex', '-1');
    current = row;
    current?.setAttribute('tabindex', '0');
  }

  // Only what changed is replaced: the browser keeps the visible rows in place when others come above.
  function setVersions(versions) {
    const focused = element.contains(document.activeElement);
    const previous = rows;
    rows = new Map(versions.map((version) => {
      const old = previous.get(version.sha);
      return [version.sha, old && contents.get(old) === JSON.stringify(version) ? old : versionRow(version)];
    }));

    for (const [sha, row] of previous) {
      if (rows.get(sha) === row) continue;
      if (row === pointed) point(null);
      row.remove();
    }
    let next = element.firstElementChild;
    for (const row of rows.values()) {
      if (row === next) next = next.nextElementSibling;
      else element.insertBefore(row, next);
    }

    showBars();

    setCurrent(rows.get(current?.dataset.sha) ?? element.firstElementChild);
    if (focused && !element.contains(document.activeElement)) current?.focus({ preventScroll: true });
  }

  function setSelected(selected, { reveal = false } = {}) {
    for (const [sha, row] of rows) row.setAttribute('aria-selected', String(selected.includes(sha)));
    const last = rows.get(selected.at(-1));
    if (last && !element.contains(document.activeElement)) setCurrent(last);
    if (reveal) last?.scrollIntoView({ block: 'nearest' });
  }

  element.addEventListener('mousedown', (event) => {
    if (event.shiftKey) event.preventDefault(); // no text selection on Shift + click
  });

  element.addEventListener('click', (event) => {
    const row = event.target.closest('.version');
    if (!row) return;
    setCurrent(row);
    row.focus({ preventScroll: true });
    const join = event.target.closest('.check') || event.ctrlKey || event.metaKey || event.shiftKey;
    onPick(row.dataset.sha, Boolean(join));
  });

  element.addEventListener('keydown', (event) => {
    const row = event.target.closest('.version');
    if (!row || event.altKey || event.ctrlKey || event.metaKey) return;
    byKeys = true;
    const targets = {
      ArrowDown: row.nextElementSibling,
      ArrowUp: row.previousElementSibling,
      Home: element.firstElementChild,
      End: element.lastElementChild,
    };
    if (event.key in targets) {
      if (targets[event.key]) {
        setCurrent(targets[event.key]);
        current.focus();
      }
    } else if (event.key === 'Enter') onPick(row.dataset.sha, false);
    else if (event.key === ' ') onPick(row.dataset.sha, true);
    else return;
    event.preventDefault();
  });

  return {
    element,
    setVersions,
    setSelected,

    setSizes(list) {
      sizes.clear();
      for (const { sha, size } of list) sizes.set(sha, size);
      showBars();
      if (pointed) onPoint(nameOf(pointed));
    },

    // The same versions stay in sight when the view or the height changes.
    setDisplay(next) {
      if (next.view !== display.view) point(null);
      const row = pointed ?? [...rows.values()].find(({ offsetTop, offsetHeight }) => offsetTop + offsetHeight > element.scrollTop);
      const offset = pointed ? pointed.offsetTop - element.scrollTop : 0;
      display = next;
      element.dataset.view = display.view;
      element.style.setProperty('--row', `${display.height}px`);
      showBars();
      if (row) element.scrollTop = row.offsetTop - offset;
    },
  };
}
