// The main view: a header, and the list of files with or without descriptions, in one of three orders and two scales.
import { button, choice, el, followPresses, isRemoving, visible } from './dom.mjs';
import { compareGroups, sideColors } from './compare.mjs';
import { colorOf, EXTENSION_COLORS } from './extensions.mjs';
import { createRows, createRuler, factsOf, GUTTER, indentOf, nameOf, nameText, ROW } from './rows.mjs';
import { barsOf, largest, orders, scales, unit } from './scale.mjs';
import { createSign, placeSquares, withMarks } from './marks.mjs';
import { createSelection } from './selection.mjs';
import { formatDate, formatSize, strings } from './strings.mjs';
import { shortSha } from './versions.mjs';

const NAME_HEIGHT = 20; // px of a frame around a name
const HEIGHT = { default: 6, min: 2, max: 30 }; // px from one bar to the next

function recall(name) {
  try {
    return localStorage.getItem(`git-visualisations.${name}`);
  } catch {
    return null; // no storage: default
  }
}

function remember(name, value) {
  try {
    localStorage.setItem(`git-visualisations.${name}`, value);
  } catch { /* works without storage, only not remembered */ }
}

// A switch in the header whose choice is remembered.
function rememberedChoice(name, caption, options, onPick, byDefault = Object.keys(options)[0]) {
  const saved = recall(name);
  let picked = Object.hasOwn(options, saved) ? saved : byDefault;
  const { element, set } = choice(caption, Object.entries(options), (value) => {
    picked = value;
    set(picked);
    remember(name, picked);
    onPick();
  });
  element.prepend(el('span', {}, `${caption}:`));
  set(picked);
  return { element, value: () => picked };
}

// The size of whole versions together: { bytes, isComplete }.
function totalSize(sides) {
  const sizes = sides.flatMap(({ files }) => files.map(({ size }) => size));
  return { bytes: sizes.reduce((sum, size) => sum + size, 0), isComplete: !sizes.includes(null) };
}

// `onDisplay` is told about every change of the view, the scale and the height of bars, `onPoint` when the
// pointer or a key comes to a file, `onLeave` when the pointer goes away and no file stays pointed at. After every
// change `onPicked` gets the paths of picked files and whether they are locked, `onPointed` those of files that are
// pointed at. `historyOf` gives the history of a repository up to a commit, null without it; then `isHistoryComing`
// tells whether to wait for it.
export function createView(element, { onDisplay, onPoint, onLeave, onPicked, onPointed, historyOf, isHistoryComing }) {
  let shown = null; // { files, sides, kind } on the screen, see show()
  let next = null; // the sides to be shown when their histories come, see showNext()
  let order = 'directories'; // of the list on the screen
  let isRated = false; // whether rows have the second bar, with the frequency of changes: only in the order by it
  let histories = []; // of the sides, for the second bar
  let withoutHistory = []; // names of repositories, when the order by changes is chosen and cannot be had
  let touched = null; // paths changed by the version that is pointed at
  let ordered = []; // all files of what is shown, in the order of the list
  let files = []; // those of them that are in the list
  let rows = []; // their elements
  let bars = []; // of each file, see barsOf()
  let max = null; // the largest size in the list
  let pointed = -1; // index of the file whose name is in the header
  let version = null; // { subject, details, names } of the version that is pointed at; goes before the file
  let extensions = [];
  let types = []; // [{ color, name, button, files }], in the legend of one version
  let typesOf = null; // the extensions that they are for, null in a comparison
  let hinted = null; // the one of them that is pointed at
  const scopes = { commits: 'changes', groups: 'all' }; // by the kind of what is shown
  let place = null; // what the scroll position belongs to
  let selectedIn = null; // { name } of the place that the picked files are from, see setPlace()
  let message = null; // a text in place of files
  let isLoading = false;
  let steps = { done: 0, all: 0 }; // of a comparison of groups
  let notice = '';

  const what = el('div', { class: 'what' });
  const status = el('span', { class: 'status', role: 'status', 'data-room': strings.loading });
  const scopeChoice = choice(strings.scope, Object.entries(strings.scopes), (value) => {
    scopes[shown.kind] = value;
    showFiles();
    toTop();
  });
  const viewChoice = rememberedChoice('view', strings.view, strings.views, () => {
    const row = list.scrollTop / step();
    showFiles();
    list.scrollTop = row * step(); // the same files stay in sight
    onDisplay(display());
  }, 'bars');
  const orderChoice = rememberedChoice('order', strings.order, strings.orders, () => {
    next ??= shown.sides;
    showNext();
    toTop();
  });
  const scaleChoice = rememberedChoice('scale', strings.scale, strings.scales, () => {
    showFiles();
    onDisplay(display());
  });
  const display = () => ({ view: viewChoice.value(), scale: scaleChoice.value(), height: ROW.bars });
  const options = el('div', { class: 'options' },
    scopeChoice.element, viewChoice.element, orderChoice.element, scaleChoice.element);
  const largestText = el('span');
  const empty = el('span');
  const unknownText = el('span');
  const legend = el('div', { class: 'legend' });
  const facts = el('div', { class: 'facts' }, largestText, unknownText, empty, legend);
  let details = []; // elements before those, see detailsOf()
  const pointedName = el('div');
  const room = el('div', { class: 'room' });
  const pointedLine = el('div', { class: 'pointed mono' }, pointedName, room);
  const header = el('header', {},
    el('div', { class: 'about' },
      el('div', { class: 'title' }, el('div', { class: 'left' }, what, status), options),
      facts),
    pointedLine);
  const progress = el('div', { class: 'progress', hidden: '' });
  const list = el('div', {
    class: 'files', tabindex: '0', role: 'listbox', 'aria-multiselectable': 'true', 'aria-label': strings.fileList,
  });
  const marked = withMarks(list);

  // From one row to the next, in px. A row has a slot for every bar, see barsOf().
  const slots = () => (shown?.kind === 'version' ? 1 : 2) * (isRated ? 2 : 1);
  const step = () => slots() * ROW[list.dataset.view] + (slots() > 1 && list.dataset.view === 'bars' ? 2 : 0);

  function showStep() {
    list.style.setProperty('--step', `${step()}px`);
    placeSquares(list, list.dataset.view === 'bars' ? slots() * ROW.bars - 1 : NAME_HEIGHT);
  }

  const countsOf = (file, { side }) => histories[side].counts(shown.sides[side].version.sha, file.path);
  const shareOf = ({ changed, existed }) => (existed ? changed / existed : 0);
  const copiesOf = (file) => file.copies ?? [{ side: 0, group: 1 }];
  // Of one copy, or else the highest one of all.
  const rateOf = (file, copy) => Math.max(...(copy ? [copy] : copiesOf(file)).map((one) => shareOf(countsOf(file, one))));
  const rateText = (file, copies = copiesOf(file)) =>
    strings.rate(copies.map((copy) => ({ group: copy.group, ...countsOf(file, copy) })));
  const factsText = (file) => factsOf(file, isRated ? rateText : undefined);
  // The texts below the name of a file, one for every other slot of its row.
  function linesOf(file) {
    if (!isRated) return file.copies ? [factsOf(file)] : [];
    if (!file.copies) return [rateText(file)];
    const rates = [1, 2].map((group) => file.copies.filter((copy) => copy.group === group))
      .map((copies) => (copies.length ? rateText(file, copies) : ''));
    return [factsOf(file), ...rates];
  }

  function setHeight(height) {
    ROW.bars = Math.min(Math.max(height, HEIGHT.min), HEIGHT.max);
    list.style.setProperty('--row', `${ROW.bars}px`);
    if (list.dataset.view) showStep();
  }
  setHeight(Number(recall('height')) || HEIGHT.default);

  function showName() {
    const file = files[pointed];
    if (hinted) {
      const size = hinted.files.reduce((sum, each) => sum + (each.size ?? 0), 0);
      pointedName.className = '';
      pointedName.replaceChildren(hinted.name, el('span', { class: 'size' }, `  ${strings.files(hinted.files.length)}  ${formatSize(size)}`));
      return;
    }
    pointedName.className = version ? 'one-line' : '';
    pointedName.replaceChildren(...(version
      ? [el('span', { class: 'subject' }, version.subject), el('span', { class: 'size' }, `  ${[...version.details, ...version.names].join('  ')}`)]
      : file ? [...nameOf(file), el('span', { class: 'size' }, `  ${factsText(file)}`)] : []));
  }

  // Shows the name of a file in the header and lights its second square; -1 for none.
  function point(index) {
    if (index === pointed) return;
    rows[pointed]?.removeAttribute('id');
    pointed = index;
    showName();
    tellPointed();
    list.removeAttribute('aria-activedescendant');
    if (index < 0) return;
    rows[index].id = 'pointed';
    list.setAttribute('aria-activedescendant', 'pointed');
  }

  const tellPicked = () => onPicked(selection.paths(), selection.isLocked());
  const tellPointed = () => onPointed((hinted?.files ?? files.slice(pointed, pointed + 1)).map(({ path }) => path)); // none for -1

  // Files changed by the version that is pointed at have the second square lit, too, and so do those of a type.
  const typeOf = (path) => colorOf(path, extensions);
  const showTouched = () => showSigns('pointed', ({ path }) => touched?.has(path) || (hinted && typeOf(path) === hinted.color));

  const signs = {
    picked: createSign((row, isPicked) => {
      row.classList.toggle('picked', isPicked);
      row.setAttribute('aria-selected', String(isPicked));
    }),
    pointed: createSign((row, isRelated) => row.classList.toggle('related', isRelated)),
  };

  function showSigns(kind, standsOut) {
    const indexes = files.flatMap((file, index) => (standsOut(file) ? [index] : []));
    signs[kind](indexes.map((index) => rows[index]));
    marked.show(kind, indexes.map((index) => index / files.length));
  }

  // ---- Picking files: a click adds them, with Ctrl it takes them away. They stay picked in the other view, scale
  // and version.

  let last = null; // path of the file that was clicked or reached with keys last
  let range = null; // the files picked with Shift and arrows, see stretch()

  function goOnFrom(path) {
    last = path;
    range = null;
  }

  const selection = createSelection(() => {
    goOnFrom(null);
    const hadFocus = selection.element.contains(document.activeElement);
    showSelection();
    if (hadFocus) list.focus({ preventScroll: true }); // the field is gone
  }, (path) => showInTheMiddle(files.findIndex((file) => file.path === path)), showClicks);

  function showSelection() {
    showSigns('picked', ({ path }) => selection.has(path));
    selection.show(ordered);
    showClicks();
  }

  // What a click would change, which depends on what is picked and on the lock.
  function showClicks() {
    list.classList.toggle('locked', selection.isLocked());
    showTypes();
    tellPicked();
  }

  // The file may not be in the list: when it did not change, or is not in this version.
  function showInTheMiddle(index) {
    if (index < 0) return;
    byKeys = true;
    list.scrollTop = (index + 0.5) * step() - list.clientHeight / 2;
    point(index);
    goOnFrom(files[index].path);
  }

  // `reached` is the path to go on from with Shift and arrows, if there is one.
  function change(paths, isAdding, reached = null) {
    goOnFrom(reached);
    if (selection.isLocked()) return;
    const before = selection.paths();
    const own = new Set(paths);
    const next = isAdding ? before.union(own) : before.difference(own);
    if (next.size === before.size) return;
    selection.replace(next, reached);
    if (shown) showSelection();
    else tellPicked(); // a text is in place of files, but versions are there
  }

  function pick(index, isAdding) {
    if (index >= 0) change([files[index].path], isAdding, files[index].path);
  }

  // ---- Types of files, in the legend: pointing at one lights its files, a click picks them all, with Ctrl it puts
  // them back. The pointer may leave one that has the focus, and point at a row instead.

  // Also picked files that this version does not have are taken away.
  function pickType({ color, files: own }, isAdding) {
    change(isAdding ? own.map(({ path }) => path) : [...selection.paths()].filter((path) => typeOf(path) === color), isAdding);
  }

  function hint(type) {
    if (type === hinted) return;
    if (type) onPoint();
    else onLeave();
    setHinted(type);
  }

  function setHinted(type) {
    hinted = type;
    showName();
    showTouched();
    tellPointed();
  }

  // A click would change nothing for a type that is full, and a click with Ctrl for one that is bare.
  function showTypes() {
    const isLocked = selection.isLocked();
    const picked = new Set([...selection.paths()].map(typeOf));
    for (const { color, button, files: own } of types) {
      const isWhole = own.every(({ path }) => selection.has(path));
      const isFull = isLocked || isWhole;
      const isBare = isLocked || !picked.has(color);
      button.classList.toggle('full', isFull);
      button.classList.toggle('bare', isBare);
      button.setAttribute('aria-pressed', String(own.length > 0 && isWhole));
      button.setAttribute('aria-disabled', String(isFull && isBare));
    }
  }

  function createType(color, name) {
    const type = { color, name, files: [] }; // the files come with the list
    const leave = () => { if (hinted === type) hint(null); }; // the focus may leave one when the pointer is at another
    type.button = button('', (event) => pickType(type, !isRemoving(event)), {
      onkeydown: (event) => { if (event.key === 'Enter' && isRemoving(event)) pickType(type, false); }, // no click comes then
      onpointerenter: () => hint(type),
      onpointerleave: leave,
      onfocus: () => { if (type.button.matches(':focus-visible')) hint(type); },
      onblur: leave,
    });
    type.button.append(el('span', { class: `part ${color}` }), name);
    type.button.style.setProperty('--own', `var(--${color})`);
    return type;
  }

  // Shift and arrows pick all files from the one where it began to the one that is reached, with Ctrl they put them
  // back. Those that are left again on the way back are as they were before.
  function stretch(steps, isJump, isAdding) {
    if (range?.isAdding !== isAdding) range = null;
    if (!range) {
      // A pointer that rests on another file does not count, as long as there is a better place to begin.
      const known = byKeys && pointed >= 0 ? pointed : files.findIndex(({ path }) => path === last);
      const from = known >= 0 ? known : pointed;
      range = { from: from < 0 ? firstInSight() : from, before: selection.paths(), isAdding };
      range.to = from < 0 && !isJump ? range.from - steps : range.from;
    }
    range.to = Math.min(Math.max(range.to + steps, 0), files.length - 1);
    const { from, to, before } = range;
    const paths = new Set(files.slice(Math.min(from, to), Math.max(from, to) + 1).map(({ path }) => path));
    last = files[to].path;
    if (!selection.isLocked()) {
      selection.replace(isAdding ? before.union(paths) : before.difference(paths), last);
      showSelection();
    }
    pointAt(to);
    reveal(to);
  }

  const { isDragged, targetOf } = followPresses(list);
  const setSpare = (height) => list.style.setProperty('padding-bottom', `${height}px`);

  list.addEventListener('click', (event) => {
    if (isDragged(event) && !getSelection().isCollapsed) return; // a part of a name was marked, to be copied
    const { scrollTop } = list;
    const index = rows.indexOf(targetOf(event).closest('.file'));
    pick(index, !isRemoving(event));
    // At the end of the list, a smaller field would move the rows down under the pointer. Until the pointer
    // leaves, its room stays empty instead.
    setSpare(0);
    if (list.scrollTop < scrollTop) {
      setSpare(scrollTop - list.scrollTop);
      list.scrollTop = scrollTop;
    }
    if (index >= 0 && selection.has(files[index].path)) reveal(index); // the field may have covered it
  });

  // The same as the button in the field, so only when that is on the screen.
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && selection.element.checkVisibility()) selection.dismiss();
  });

  function toTop() {
    list.scrollTo(0, 0);
    point(-1);
  }

  // Sizes and rates have a unit each. Rates are always drawn in a linear scale.
  function fit() {
    width = list.clientWidth;
    const indents = files.map((file) => (list.dataset.view === 'bars' ? indentOf(file) : GUTTER));
    const share = (valueOf) => {
      const drawn = bars.flatMap((own, index) => own.map((bar) => ({ indent: indents[index], value: valueOf(bar) })));
      return `${unit(drawn, width)}px`;
    };
    list.style.setProperty('--unit', share(({ size }) => valueOf(size ?? 0)));
    list.style.setProperty('--rate', share(({ rate }) => rate ?? 0));
  }
  const valueOf = (size) => scales[scaleChoice.value()](size, max);
  let width = 0; // of the list, which bars are measured by
  new ResizeObserver(() => { if (list.clientWidth !== width) fit(); }).observe(list);

  function showFiles() {
    const { files: all, sides, kind } = shown;
    const scope = scopes[kind];
    const view = viewChoice.value();
    const before = files[pointed]?.path;
    point(-1);
    range = null; // other files may stand between its ends now
    ordered = orders[order](all, rateOf);
    files = scope === 'changes' ? ordered.filter((file) => file.status !== 'same') : ordered;
    max = largest(files);
    const byType = Map.groupBy(files, ({ path }) => typeOf(path));
    for (const type of types) type.files = byType.get(type.color) ?? [];
    scopeChoice.set(scope);
    largestText.textContent = max === null ? '' : strings.largest(max);
    // As the size of the repository, also of those not listed.
    const unknown = all.filter((file) => (file.copies ?? [file]).some(({ size }) => size === null)).length;
    unknownText.textContent = unknown ? strings.unknownSizes(unknown) : '';
    empty.textContent = files.length ? '' : all.length ? strings.noChanges : strings.noFiles;

    list.className = `files ${view}`;
    list.classList.toggle('compared', kind !== 'version');
    list.dataset.view = view;
    showStep();
    const ruler = createRuler(getComputedStyle(list).font);
    const colors = sideColors(sides);
    bars = files.map((file) => barsOf(file, { color: typeOf(file.path), colors, rateOf: isRated && rateOf }));
    const created = createRows(view, files, { bars, value: valueOf, ruler, linesOf, rateText: isRated ? rateText : undefined });
    rows = created.rows;
    list.replaceChildren(...created.groups);
    showSelection();
    setHinted(hinted); // it may have other files now

    pointedLine.hidden = view !== 'bars';
    fit();
    if (view === 'bars') room.textContent = '0'.repeat(Math.max(0, ...files.map((file) => ruler.columns(nameText(file, isRated ? rateText : undefined)))));
    if (before !== undefined) point(files.findIndex((file) => file.path === before));
  }

  function pointAt(index) {
    if (index >= 0 && hinted) setHinted(null);
    point(index);
    if (index >= 0) onPoint();
  }

  // ---- Pointing at a file. When keys scroll the list, the bars move under a resting pointer, and the
  // browser reports that too; until the pointer itself moves, it does not count.

  let byKeys = false;
  let isKeyed = false; // the focus came with a key, or keys were used since the pointer was last pressed
  const pointFrom = (event) => pointAt(rows.indexOf(event.target.closest('.file')));
  list.addEventListener('pointerover', (event) => { if (!byKeys) pointFrom(event); });
  list.addEventListener('pointermove', (event) => {
    if (byKeys) pointFrom(event);
    byKeys = false;
  });
  list.addEventListener('pointerdown', (event) => {
    byKeys = false;
    isKeyed = false;
    pointFrom(event);
  });
  list.addEventListener('wheel', () => { byKeys = false; }, { passive: true });
  list.addEventListener('pointerleave', (event) => {
    setSpare(0);
    if (event.pointerType === 'touch') return; // a lifted finger also leaves; the name it asked for stays
    byKeys = isKeyed && document.activeElement === list;
    if (byKeys) return;
    point(-1);
    onLeave();
  });

  // With the keyboard, the lit square shows where the focus is, so some file always has it.
  const firstInSight = () => Math.min(Math.ceil(list.scrollTop / step()), files.length - 1);
  list.addEventListener('focus', () => {
    if (!list.matches(':focus-visible')) return;
    isKeyed = true;
    if (pointed >= 0) return;
    byKeys = true;
    pointAt(firstInSight());
  });
  // It goes out with the focus, but not when the whole window loses it: then the list is still the active element.
  list.addEventListener('blur', () => { if (byKeys && document.activeElement !== list) point(-1); });
  // The same for a file that the field of picked ones has shown.
  selection.element.addEventListener('keydown', (event) => { if (event.key === 'Tab' && byKeys) point(-1); });

  // Scrolls no further than needed to see the whole row.
  function reveal(index) {
    byKeys = true;
    const height = step();
    const top = index * height;
    list.scrollTop = Math.min(top, Math.max(list.scrollTop, top + height - list.clientHeight));
  }

  list.addEventListener('keydown', (event) => {
    if (!files.length || event.altKey) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      isKeyed = true;
      if (event.repeat || pointed < 0) return;
      pick(pointed, !isRemoving(event));
      reveal(pointed); // the field may have covered it
      return;
    }
    const page = Math.max(1, Math.floor(list.clientHeight / step()) - 1);
    const steps = {
      ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page, Home: -files.length, End: files.length,
    };
    if (!Object.hasOwn(steps, event.key) || (isRemoving(event) && !event.shiftKey)) return;
    event.preventDefault();
    isKeyed = true;
    const isJump = event.key === 'Home' || event.key === 'End';
    if (event.shiftKey) {
      stretch(steps[event.key], isJump, !isRemoving(event));
      return;
    }
    const target = pointed < 0 && !isJump ? firstInSight() : // the first arrow points at the top of what is seen
      pointed + steps[event.key];
    const index = Math.min(Math.max(target, 0), files.length - 1);
    goOnFrom(files[index].path);
    pointAt(index);
    reveal(index);
  });

  // What stands for the colours: extensions, or the sides of a comparison. Types stay as long as they are the same, for
  // one of them may have the focus.
  function showLegend() {
    const item = (color, text) => el('span', {}, el('span', { class: `part ${color}` }), text);
    const { sides, kind } = shown;
    const wanted = kind === 'version' ? extensions : null;
    if (wanted && wanted === typesOf) return;
    typesOf = wanted;
    hint(null);
    legend.classList.toggle('types', kind === 'version');
    if (kind !== 'version') {
      types = [];
      const colors = sideColors(sides);
      const name = ({ group, repo, version, isNewest }) => (kind === 'commits' ? shortSha(version.sha)
        : `${group}: ${visible(repo.name)}${isNewest ? '' : ` ${shortSha(version.sha)}`}`);
      legend.replaceChildren(...sides.map((side, index) => item(colors[index], name(side))), item('muted', strings.allIdentical));
    } else {
      types = extensions.length ? [
        ...extensions.map((extension, index) => createType(EXTENSION_COLORS[index], visible(strings.extension(extension)))),
        createType('muted', strings.otherExtensions),
      ] : [];
      legend.replaceChildren(...types.map((type) => type.button));
    }
  }

  function titleOf(sides, kind) {
    if (kind === 'version') return [visible(sides[0].version.subject)];
    if (kind === 'groups') return [strings.groupsTitle]; // the legend names their members
    const [older, newer] = sides.map(({ version }) => el('span', { class: 'side' },
      el('span', { class: 'mono' }, shortSha(version.sha)),
      el('span', { class: 'subject' }, visible(version.subject))));
    return [older, el('span', {}, '→'), newer];
  }

  function detailsOf(files, sides, kind) {
    if (kind === 'version') {
      const [{ version }] = sides;
      return [
        el('span', { class: 'mono' }, shortSha(version.sha)),
        el('span', {}, formatDate(new Date(version.time * 1000))),
        el('span', {}, visible(version.author)),
        el('span', {}, strings.files(files.length)),
        el('span', {}, strings.repoSize([totalSize(sides)])),
      ];
    }
    const total = (status) => files.filter((file) => file.status === status).length;
    const isMany = kind === 'groups';
    return [
      el('span', { class: 'removed' }, isMany ? strings.onlyIn(1, total('removed')) : strings.removed(total('removed'))),
      el('span', { class: 'added' }, isMany ? strings.onlyIn(2, total('added')) : strings.added(total('added'))),
      el('span', { class: 'changed' }, isMany ? strings.different(total('changed')) : strings.changed(total('changed'))),
      el('span', {}, strings.same(total('same'))),
      el('span', {}, strings.repoSize([1, 2].map((group) => totalSize(sides.filter((side) => side.group === group))), isMany)),
    ];
  }

  const layout = () => { if (!list.isConnected) element.replaceChildren(progress, header, marked.element, selection.element); };

  // What goes on, or else remarks about what is shown.
  function showStatus() {
    const { done, all } = steps;
    progress.hidden = done === all;
    if (all) progress.style.setProperty('width', `${(done / all) * 100}%`);
    const remarks = [notice, withoutHistory.length ? strings.about(withoutHistory, strings.noHistory) : ''].filter(Boolean);
    status.textContent = message ?? (done < all ? strings.comparing(done, all) : isLoading || next ? strings.loading : remarks.join(', '));
  }

  const lacksHistory = ({ repo, version }) => !historyOf(repo.id, version.sha);

  // The order by changes waits for the history of all sides, and what was on the screen stays until then: otherwise
  // rows would change places under the pointer. Without the history files go by directories.
  function showNext() {
    const isByChanges = orderChoice.value() === 'frequency';
    const lacking = isByChanges ? next.filter(lacksHistory) : [];
    if (!lacking.some(({ repo }) => isHistoryComing(repo.id))) {
      const sides = next;
      next = null;
      withoutHistory = [...new Set(lacking.map(({ repo }) => visible(repo.name)))];
      isRated = isByChanges && !lacking.length;
      order = isRated || !isByChanges ? orderChoice.value() : 'directories';
      histories = isRated ? sides.map(({ repo, version }) => historyOf(repo.id, version.sha)) : [];
      if (sides === shown?.sides) showFiles();
      else showSides(sides);
    }
    showStatus();
  }

  function showSides(sides) {
    const kind = sides.length === 1 ? 'version' : sides.every(({ repo }) => repo === sides[0].repo) ? 'commits' : 'groups';
    const nextPlace = kind === 'groups' ? kind : `${sides[0].repo.id} ${kind}`;
    let all = sides[0].files;
    if (kind !== 'version') {
      // The name of the repository goes with a file only where the group does not tell it.
      const nameless = sides.map(({ group }) => sides.filter((side) => side.group === group).length === 1);
      all = compareGroups(sides);
      for (const { copies } of all) for (const copy of copies) if (!nameless[copy.side]) copy.name = visible(sides[copy.side].repo.name);
    }
    shown = { files: all, sides, kind };
    what.className = kind === 'commits' ? 'what pair' : 'what';
    what.replaceChildren(...titleOf(sides, kind));
    showLegend();
    for (const each of details) each.remove();
    details = detailsOf(all, sides, kind);
    facts.prepend(...details);
    facts.hidden = false;
    options.hidden = false;
    scopeChoice.element.hidden = kind === 'version';
    showFiles();
    if (place !== nextPlace) toTop();
    place = nextPlace;
  }

  return {
    display,

    // Makes bars higher or lower by `change` px, 0 brings the default back. The bar that is pointed at, or
    // else the first one in sight, stays in its place.
    changeHeight(change) {
      if (viewChoice.value() !== 'bars') return;
      const index = pointed < 0 ? list.scrollTop / step() : pointed;
      const offset = index * step() - list.scrollTop;
      setHeight(change ? ROW.bars + change : HEIGHT.default);
      remember('height', ROW.bars);
      byKeys = true;
      list.scrollTop = index * step() - offset;
      marked.draw();
      onDisplay(display());
    },

    // The name of the version whose bar is pointed at: { subject, details, names }; null for none.
    showVersionName(name) {
      if (name && hinted) setHinted(null);
      version = name;
      showName();
    },

    // To be called when a history has come, or will not come.
    historyChanged() {
      if (withoutHistory.length && !shown.sides.some(lacksHistory)) next ??= shown.sides;
      if (next) showNext();
    },

    // Lets the files with these paths stand out; null for none.
    mark(paths) {
      touched = paths;
      showTouched();
    },

    // The same as a click on these files.
    pick: (paths, isAdding) => change(paths, isAdding),

    // Files stay picked for as long as the place is the same, a repository or groups of them, or while they are locked.
    // placeOfPicked() is another one after every change, also there and back.
    placeOfPicked: () => selectedIn,
    setPlace(name) {
      if (name === selectedIn?.name) return;
      selectedIn = { name };
      if (selection.isLocked()) return;
      selection.clear();
      goOnFrom(null);
      tellPicked();
    },

    // The most popular extensions of the repositories that are shown, from the first. Comes before their files.
    setExtensions(ranked) {
      extensions = ranked;
    },

    // Shows one version, or two groups of them compared; group 1 comes first. Goes after showLoading().
    // sides: [{ group: 1 | 2, repo: { id, name }, version, isNewest, files: { path, id, size }[] }]
    show(sides) {
      isLoading = false;
      next = sides;
      showNext();
    },

    // How far a comparison of groups has come; it may go on when files are already shown.
    showProgress(done, all) {
      steps = { done, all };
      showStatus();
    },

    // The files on the screen stay until the new ones arrive.
    showLoading() {
      layout();
      isLoading = true;
      message = null;
      next = null;
      steps = { done: 0, all: 0 };
      showStatus();
    },

    // A remark next to the title, for as long as it applies.
    setNotice(text) {
      notice = text;
      showStatus();
    },

    // Only a text: loading, an error, nothing to show.
    showMessage(text) {
      layout();
      isLoading = false;
      message = text;
      next = null;
      steps = { done: 0, all: 0 };
      withoutHistory = [];
      showStatus();
      shown = null;
      place = null;
      what.replaceChildren();
      facts.hidden = true;
      options.hidden = true;
      pointedLine.hidden = viewChoice.value() !== 'bars'; // it still names the versions that are pointed at
      room.textContent = '';
      selection.element.hidden = true;
      hint(null);
      point(-1);
      files = [];
      rows = [];
      list.replaceChildren();
    },

    showLogin(onSubmit) {
      if (element.querySelector('form')) return;
      point(-1); // nothing tells that the pointer left the list, which goes away
      const input = el('input', { type: 'password', name: 'password', autocomplete: 'current-password' });
      const message = el('span', { role: 'status' });
      const enter = el('button', { type: 'submit' }, strings.enter);
      const form = el('form', {
        class: 'login',
        novalidate: '',
        async onsubmit(event) {
          event.preventDefault();
          if (enter.disabled) return;
          enter.disabled = true;
          message.textContent = '';
          message.textContent = await onSubmit(input.value) ?? '';
          enter.disabled = false;
          input.select();
        },
      }, el('label', {}, el('span', {}, strings.password), input), enter, message);
      element.replaceChildren(form);
      input.focus();
    },
  };
}
