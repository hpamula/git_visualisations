// The list of versions: one or two of them selected, moved through with the keyboard.
import { el, visible } from './dom.mjs';
import { scales } from './scale.mjs';
import { formatDate, strings } from './strings.mjs';

const SETTLE_MS = 150; // without scrolling, before asking about commits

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
    el('div', { class: 'details' }, ...details),
    el('div', { class: 'change' }));
  row.dataset.sha = version.sha;
  contents.set(row, JSON.stringify(version));
  return row;
}

// `onVisible` is told when rows whose change is not known come into sight.
export function createVersionList(onPick, onVisible) {
  const element = el('div', {
    class: 'versions', role: 'listbox', 'aria-multiselectable': 'true', 'aria-label': strings.versions,
  });
  let rows = new Map();
  let current = null; // the one row reachable with Tab

  // ---- The change made by a commit, as a bar. Only commits in sight are asked about, because the server
  // may have to fetch their files first.

  const changes = new Map(); // sha -> { added, removed } in bytes, null when unknown to the server too
  const inSight = new Set(); // rows
  let scale = 'logarithmic';
  let timer = null;

  const observer = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) inSight[isIntersecting ? 'add' : 'delete'](target);
    clearTimeout(timer);
    timer = setTimeout(onVisible, SETTLE_MS);
  }, { root: element });

  // The largest of the known commits fills the whole width.
  function showChanges() {
    const known = [...rows].map(([sha, row]) => [row, changes.get(sha)]).filter(([, change]) => change);
    const total = ({ added, removed }) => added + removed;
    const max = known.reduce((most, [, change]) => Math.max(most, total(change)), 0);
    for (const [row, change] of known) {
      const width = total(change) && scales[scale](total(change), max) / total(change);
      const bar = row.lastElementChild;
      bar.setAttribute('role', 'img');
      bar.setAttribute('aria-label', strings.change(change));
      bar.replaceChildren(...['added', 'removed'].map((role) => {
        const part = el('span', { class: `part ${role}` });
        part.style.setProperty('width', `${change[role] * width * 100}%`);
        return part;
      }));
    }
  }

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
      row.remove();
      observer.unobserve(row);
      inSight.delete(row);
    }
    let next = element.firstElementChild;
    for (const row of rows.values()) {
      if (row === next) next = next.nextElementSibling;
      else element.insertBefore(row, next);
    }

    for (const [sha, row] of rows) if (previous.get(sha) !== row) observer.observe(row);
    for (const [sha, change] of changes) if (!change) changes.delete(sha); // worth another try
    showChanges();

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

  return {
    element,
    setVersions,
    setSelected,

    // Versions in sight whose change is not known yet.
    unknown: () => [...inSight].map((row) => row.dataset.sha).filter((sha) => !changes.has(sha)),

    setChanges(list) {
      for (const { sha, added, removed } of list) changes.set(sha, added === null ? null : { added, removed });
      showChanges();
    },

    setScale(name) {
      scale = name;
      showChanges();
    },
  };
}
