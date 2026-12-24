// One row per file, in two views: a thin filled bar with an indent, or a frame around the file's name.
import { el, visiblePath } from './dom.mjs';
import { colorOf } from './extensions.mjs';
import { parts } from './scale.mjs';
import { sizeText, strings } from './strings.mjs';

export const ROW = { bars: 6, names: 24 }; // px from one row to the next; that of bars can be changed
const MARGIN = 6; // px from the edge of a frame to the name
const INDENT = 16; // px per directory level
const GUTTER = 16; // px before all files, for the line that leads to a picked one; as in style.css
const GROUP = 100; // rows

export const indentOf = (file) => GUTTER + (file.path.split('/').length - 1) * INDENT;

const isAscii = (text) => /^[ -~]*$/.test(text);

// Names written from right to left must not change places with each other, so each one stands apart.
const directories = (path) => (isAscii(path) ? [path]
  : path.split('/').slice(0, -1).flatMap((name) => [el('span', { class: 'segment' }, name), '/']));

// The sign of a comparison, the directory and the name.
export function nameOf(file) {
  const path = visiblePath(file.path);
  const slash = path.lastIndexOf('/') + 1;
  return [
    ...(file.status ? [el('span', { class: `sign ${file.status}` }, strings.signs[file.status])] : []),
    ...(slash ? [el('span', { class: 'directory' }, ...directories(path.slice(0, slash)))] : []),
    el('span', { class: 'base' }, path.slice(slash)),
  ];
}

// The same with the size, as one text as wide as the line in the header.
export const nameText = (file) => `${file.status ? '  ' : ''}${visiblePath(file.path)}  ${sizeText(file)}`;

// The same as a line to copy.
export const lineOf = (file) => {
  const sign = strings.signs[file.status];
  return `${sign ? `${sign} ` : ''}${visiblePath(file.path)}  ${file.missing ? strings.notInVersion : sizeText(file)}`;
};

const label = (file) => `${strings.signs[file.status] ?? ''} ${visiblePath(file.path)}, ${sizeText(file)}`.trim();

// The parts of a bar stand side by side; `width` turns the value of a part into a CSS length.
const bar = (segments, value, width) => segments.map(({ role, from, to }) => {
  const part = el('span', { class: `part ${role}` });
  part.style.setProperty('width', width(value(to) - value(from)));
  return part;
});

// The bar below the first one: how often the file was changed. A frame, so that the two are told apart.
function rateBar(file, { extensions, rateOf }) {
  const element = el('span', { class: `part rate ${colorOf(file.path, extensions)}` });
  element.style.setProperty('width', `calc(var(--rate) * ${rateOf(file)})`);
  return element;
}

function barRow(file, segments, value) {
  const row = el('li', {
    class: `file ${file.status ?? ''}`, role: 'option', 'aria-selected': 'false', 'aria-label': label(file),
  }, ...bar(segments ?? [], value, (fraction) => `calc(var(--unit) * ${fraction})`));
  row.style.setProperty('--start', `${indentOf(file)}px`);
  return row;
}

// The name lies over the bar.
function nameRow(file, segments, value) {
  const name = el('div', { class: 'name' }, ...nameOf(file));
  name.style.setProperty('left', `${MARGIN + indentOf(file)}px`);
  if (!segments) name.append(el('span', { class: 'unknown' }, strings.noContent));
  return el('li', { class: 'file' }, ...bar(segments ?? [], value, (fraction) => `${fraction * 100}%`), name);
}

// Measures texts in a font of a fixed width; only characters from outside ASCII may differ in it.
export function createRuler(font) {
  const pen = document.createElement('canvas').getContext('2d');
  pen.font = font;
  const column = pen.measureText('0').width;
  const width = (text) => (isAscii(text) ? text.length * column : pen.measureText(text).width);
  return {
    column,
    width,
    // How many characters of ASCII take at least as many lines. A wide character that does not fit at the
    // end of a line leaves a gap there, hence the extra tenth.
    columns: (text) => (isAscii(text) ? text.length : Math.ceil((width(text) / column) * 1.1) + 1),
  };
}

// The room taken by the longest name in its row, in px.
function longestName(files, ruler) {
  let longest = 0;
  for (const file of files) {
    const extra = (file.status ? 2 : 0) + (parts(file) ? 0 : 2 + strings.noContent.length);
    const width = ruler.width(visiblePath(file.path)) + extra * ruler.column;
    longest = Math.max(longest, Math.ceil(MARGIN + indentOf(file) + width));
  }
  return longest;
}

// Rows come in groups, and the browser skips the work for groups out of sight (content-visibility),
// so that thousands of files appear at once and names still can be searched with the browser's own search.
// A skipped group has no known width, hence --longest.
// With `rateOf` every row has two bars, and `rateText` is written on the second one next to names.
export function createRows(view, files, { extensions, value, ruler, rateOf, rateText }) {
  const create = view === 'bars' ? barRow : nameRow;
  const rows = files.map((file) => create(file, parts(file, colorOf(file.path, extensions)), value));
  if (rateOf) {
    files.forEach((file, index) => {
      rows[index].append(rateBar(file, { extensions, rateOf }));
      if (view !== 'names') return;
      const text = el('div', { class: 'name second' }, rateText(file));
      text.style.setProperty('left', `${MARGIN + indentOf(file)}px`);
      rows[index].append(text);
    });
  }
  const longest = view === 'names' ? longestName(files, ruler) : 0;
  const groups = [];
  for (let start = 0; start < rows.length; start += GROUP) {
    const members = rows.slice(start, start + GROUP);
    const group = el('ul', view === 'bars' ? { role: 'group' } : {}, ...members);
    group.style.setProperty('height', `calc(var(--step) * ${members.length})`);
    group.style.setProperty('--longest', `${longest}px`);
    groups.push(group);
  }
  return { rows, groups };
}
