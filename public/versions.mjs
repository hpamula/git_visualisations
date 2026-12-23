// The list of versions: one or two of them selected, moved through with the keyboard.
import { el, visible } from './dom.mjs';
import { formatDate, strings } from './strings.mjs';

export const shortSha = (sha) => sha.slice(0, 8);

// The next selection, in the order of picking. `join` adds to or removes from a comparison.
export function pick(selected, sha, join) {
  if (!join) return [sha];
  if (!selected.includes(sha)) return [...selected.slice(-1), sha];
  return selected.length > 1 ? selected.filter((other) => other !== sha) : selected;
}

const contents = new WeakMap(); // row -> what it shows

function versionRow(version) {
  const details = [
    el('span', { class: 'mono' }, shortSha(version.sha)),
    el('span', {}, formatDate(new Date(version.time * 1000))),
    ...version.tags.map((tag) => el('span', {}, visible(strings.tag(tag)))),
  ];
  if (version.branch !== null) details.push(el('span', {}, visible(strings.branch(version.branch))));

  const row = el('div', { class: 'version', role: 'option', tabindex: '-1', 'aria-selected': 'false' },
    el('span', { class: 'check' }),
    el('div', { class: 'subject' }, visible(version.subject)),
    el('div', { class: 'details' }, ...details));
  row.dataset.sha = version.sha;
  contents.set(row, JSON.stringify(version));
  return row;
}

export function createVersionList(onPick) {
  const element = el('div', {
    class: 'versions', role: 'listbox', 'aria-multiselectable': 'true', 'aria-label': strings.versions,
  });
  let rows = new Map();
  let current = null; // the one row reachable with Tab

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

    for (const [sha, row] of previous) if (rows.get(sha) !== row) row.remove();
    let next = element.firstElementChild;
    for (const row of rows.values()) {
      if (row === next) next = next.nextElementSibling;
      else element.insertBefore(row, next);
    }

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

  return { element, setVersions, setSelected };
}
