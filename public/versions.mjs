// The list of versions: one or two of them selected, moved through with the keyboard.
import { el, followPresses, isRemoving, visible } from './dom.mjs';
import { placeSquares, withMarks } from './marks.mjs';
import { scales } from './scale.mjs';
import { formatDate, formatSize, strings } from './strings.mjs';

const SUBJECT = { top: 4, height: 18 }; // px, its line in a row with a name; as in style.css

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

// Rows are bars alone or names with bars, as chosen for files. `onPick` gets a sha and what to do with it: 'show',
// 'join' (add it to a comparison or take it away) or 'remove' (put back the files that it changed). `onPoint` gets
// { sha, subject, details, names } of the version that is pointed at, null for none. `onSpan` gets the shas of the two
// ends of what Shift and arrows went over, or of the only one, and whether it has just begun.
export function createVersionList(onPick, onPoint, onSpan) {
  const element = el('div', {
    class: 'versions', 'data-view': 'bars', role: 'listbox', 'aria-multiselectable': 'true', 'aria-label': strings.versions,
  });
  const marked = withMarks(element);
  let rows = new Map();
  let related = { picked: new Set(), pointed: new Set() }; // shas, see mark()
  let current = null; // the one row reachable with Tab
  let idle = null; // sha, see setIdle()
  let spanFrom = null; // sha where Shift and arrows began

  // ---- The size of the whole repository in each version, as a bar; the largest one fills the width.

  const sizes = new Map(); // sha -> bytes, null when unknown
  let display = {}; // { view, scale, height }, set before the first versions come

  // The bar of one version, without its length yet, and the text for a screen reader.
  function showSize(row) {
    const isKnown = (sizes.get(row.dataset.sha) ?? null) !== null;
    row.lastElementChild.replaceChildren(...(isKnown ? [el('span', { class: 'part' })] : []));
    const { subject, details, names } = nameOf(row);
    row.setAttribute('aria-label', [subject, ...names, ...details].join(', '));
  }

  function showLengths() {
    let max = 0;
    for (const sha of rows.keys()) max = Math.max(max, sizes.get(sha) ?? 0);
    for (const [sha, row] of rows) {
      const part = row.lastElementChild.firstElementChild;
      part?.style.setProperty('width', `${scales[display.scale](sizes.get(sha), max) * 100}%`);
    }
  }

  function nameOf(row) {
    const version = JSON.parse(contents.get(row));
    const size = sizes.get(version.sha);
    const sizeText = size === undefined ? [] : [size === null ? strings.unknownSize : formatSize(size)];
    const [sha, date, ...names] = detailsOf(version);
    return { sha: version.sha, subject: visible(version.subject), details: [sha, date, ...sizeText], names };
  }

  // ---- Pointing at a bar. As with files: rows that keys move under a resting pointer do not count.

  let pointed = null; // row
  let byKeys = false;

  function point(row) {
    if (row === pointed) return;
    pointed?.classList.remove('aimed');
    pointed = row;
    pointed?.classList.add('aimed');
    onPoint(row && nameOf(row));
  }
  const pointAgain = () => { if (pointed) onPoint(nameOf(pointed)); };

  element.addEventListener('pointerover', (event) => { if (!byKeys) point(event.target.closest('.version')); });
  element.addEventListener('pointermove', (event) => {
    if (byKeys) point(event.target.closest('.version'));
    byKeys = false;
  });
  element.addEventListener('wheel', () => { byKeys = false; }, { passive: true });
  element.addEventListener('pointerleave', (event) => { if (event.pointerType !== 'touch') point(null); });
  element.addEventListener('focusin', (event) => point(event.target.closest('.version')));
  element.addEventListener('focusout', () => point(null));

  function showRelated() {
    const places = { picked: [], pointed: [] };
    [...rows].forEach(([sha, row], index) => {
      for (const kind of ['picked', 'pointed']) {
        const isRelated = related[kind].has(sha);
        row.classList.toggle(kind === 'picked' ? 'touched' : 'related', isRelated);
        if (isRelated) places[kind].push(index / rows.size);
      }
    });
    marked.show(places);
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
      if (old && contents.get(old) === JSON.stringify(version)) return [version.sha, old];
      const row = versionRow(version);
      showSize(row);
      return [version.sha, row];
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

    showLengths();
    showRelated();

    setCurrent(rows.get(current?.dataset.sha) ?? element.firstElementChild);
    if (focused && !element.contains(document.activeElement)) current?.focus({ preventScroll: true });
  }

  function setSelected(selected, { reveal = false } = {}) {
    for (const [sha, row] of rows) {
      const isSelected = selected.includes(sha);
      row.setAttribute('aria-selected', String(isSelected));
      if (isSelected && selected.length === 1) row.setAttribute('aria-current', 'true');
      else row.removeAttribute('aria-current');
    }
    const last = rows.get(selected.at(-1));
    if (last && !element.contains(document.activeElement)) setCurrent(last);
    if (reveal) last?.scrollIntoView({ block: 'nearest' });
  }

  element.addEventListener('mousedown', (event) => {
    if (event.shiftKey) event.preventDefault(); // no text selection on Shift + click
  });

  const { targetOf } = followPresses(element);
  element.addEventListener('click', (event) => {
    const target = targetOf(event);
    const row = target.closest('.version');
    if (!row?.isConnected) return;
    setCurrent(row);
    row.focus({ preventScroll: true });
    spanFrom = null;
    const isJoining = target.closest('.check') || event.shiftKey;
    onPick(row.dataset.sha, isRemoving(event) ? 'remove' : isJoining ? 'join' : 'show');
  });

  element.addEventListener('keydown', (event) => {
    const row = event.target.closest('.version');
    if (!row || event.altKey || (isRemoving(event) && event.key !== 'Enter')) return;
    byKeys = true;
    const targets = {
      ArrowDown: row.nextElementSibling,
      ArrowUp: row.previousElementSibling,
      Home: element.firstElementChild,
      End: element.lastElementChild,
    };
    if (event.key in targets) {
      const target = targets[event.key];
      const isNew = !event.shiftKey || !rows.has(spanFrom);
      if (isNew) spanFrom = event.shiftKey ? row.dataset.sha : null;
      if (target) {
        setCurrent(target);
        current.focus();
        if (event.shiftKey) onSpan([...new Set([spanFrom, target.dataset.sha])], isNew);
      }
    } else if (event.key === 'Enter' || event.key === ' ') {
      spanFrom = null;
      onPick(row.dataset.sha, event.key === ' ' ? 'join' : isRemoving(event) ? 'remove' : 'show');
    } else return;
    event.preventDefault();
  });

  return {
    element: marked.element,
    setVersions,

    // Commits that changed picked files have a white bar, those that changed the file that is pointed at have
    // the second square lit. The two do not depend on each other. Both are sets of shas.
    mark(shas) {
      related = shas;
      showRelated();
    },

    setSelected,

    // The version that a click would change nothing for, null for none.
    setIdle(sha) {
      if (sha === idle && (sha === null || rows.get(sha)?.classList.contains('idle'))) return;
      rows.get(idle)?.classList.remove('idle');
      idle = sha;
      rows.get(idle)?.classList.add('idle');
    },

    pointAtNone: () => point(null),
    pointAgain, // when there is more to tell about a version

    setSizes(list) {
      for (const { sha, size } of list) {
        if (sizes.get(sha) === size) continue;
        sizes.set(sha, size);
        if (rows.has(sha)) showSize(rows.get(sha));
      }
      showLengths();
      pointAgain();
    },

    // The same versions stay in sight when the view or the height changes: the one that is pointed at or
    // else the first one, and the one chosen last.
    setDisplay(next) {
      const { view, scale, height } = display;
      display = next;
      if (scale !== display.scale) showLengths();
      if (view === display.view && height === display.height) return;
      const { scrollTop, clientHeight } = element;
      const isSeen = (row) => row.offsetTop + row.offsetHeight > scrollTop && row.offsetTop < scrollTop + clientHeight;
      const first = [...rows.values()].find(isSeen);
      const chosen = current && isSeen(current) ? current : null;
      const held = view === display.view ? pointed : null;
      const offset = held ? held.offsetTop - scrollTop : 0;
      if (view !== display.view) point(null);
      element.dataset.view = display.view;
      element.style.setProperty('--row', `${display.height}px`);
      if (display.view === 'bars') placeSquares(element, display.height - 1);
      else placeSquares(element, SUBJECT.height, SUBJECT.top);
      const anchor = held ?? first;
      if (anchor) element.scrollTop = anchor.offsetTop - offset;
      if (!held) chosen?.scrollIntoView({ block: 'nearest' });
      marked.draw();
    },
  };
}
